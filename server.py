import base64
import hashlib
import io
import json
import logging
import os
import secrets
import sys
from datetime import date, datetime

import numpy as np
from PIL import Image
import tornado.ioloop
import tornado.web

# Ensure attendance_system is on sys.path
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

# Suppress Streamlit bare-mode warnings when importing backend components
logging.getLogger("streamlit").setLevel(logging.ERROR)
for name in list(logging.Logger.manager.loggerDict):
    if name.startswith("streamlit"):
        logging.getLogger(name).setLevel(logging.ERROR)

try:
    import streamlit as st
except ImportError:
    st = None  # Streamlit not available in production (Railway) — that's fine

import sqlite3
from components import auth, db, face_engine, geo_utils, liveness, utils

# In-memory session cache backed by SQLite web_sessions table
SESSIONS: dict[str, dict] = {}
RATE_LIMITS: dict[str, list[float]] = {}
FRONTEND_DIR = os.path.join(BASE_DIR, "frontend")


def check_rate_limit(key: str, max_attempts: int = 10, window_sec: int = 60) -> tuple[bool, int]:
    import time
    now = time.time()
    attempts = [t for t in RATE_LIMITS.get(key, []) if now - t < window_sec]
    RATE_LIMITS[key] = attempts
    if len(attempts) >= max_attempts:
        retry_after = max(1, int(window_sec - (now - attempts[0])))
        return False, retry_after
    attempts.append(now)
    return True, 0


class CustomJSONEncoder(json.JSONEncoder):
    def default(self, obj):
        if isinstance(obj, (datetime, date)):
            return obj.isoformat()
        if isinstance(obj, np.integer):
            return int(obj)
        if isinstance(obj, np.floating):
            return float(obj)
        if isinstance(obj, np.ndarray):
            return obj.tolist()
        if isinstance(obj, bytes):
            return None
        return super().default(obj)


def json_dumps(data) -> str:
    return json.dumps(data, cls=CustomJSONEncoder)


def sanitize_student(s: dict) -> dict:
    return {
        "id": s.get("id"),
        "roll_number": s.get("roll_number"),
        "name": s.get("name"),
        "email": s.get("email"),
        "course": s.get("course"),
        "year": s.get("year"),
        "division": s.get("division"),
        "phone": s.get("phone"),
        "has_face": s.get("face_encoding") is not None,
        "registration_date": str(s.get("registration_date", "")),
        "is_active": s.get("is_active", 1),
    }


def sanitize_teacher(t: dict) -> dict:
    return {
        "id": t.get("id"),
        "teacher_id": t.get("teacher_id"),
        "name": t.get("name"),
        "email": t.get("email"),
        "phone": t.get("phone"),
        "registration_date": str(t.get("registration_date", "")),
        "is_active": t.get("is_active", 1),
    }


def decode_base64_image(data_url: str) -> Image.Image:
    if "," in data_url:
        _, encoded = data_url.split(",", 1)
    else:
        encoded = data_url
    image_bytes = base64.b64decode(encoded)
    img = Image.open(io.BytesIO(image_bytes))
    img.load()
    return img


# ── Radar, Presets, Pings & Persistent Sessions (isolated tables in attendance.db) ──

def init_radar_table():
    os.makedirs(os.path.dirname(db.DB_PATH), exist_ok=True)
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS session_radar (
                session_id INTEGER PRIMARY KEY,
                enabled INTEGER DEFAULT 0,
                latitude REAL,
                longitude REAL,
                radius_meters REAL DEFAULT 100.0,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS web_sessions (
                token TEXT PRIMARY KEY,
                user_json TEXT NOT NULL,
                liveness_json TEXT DEFAULT '{}',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS radar_presets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                teacher_db_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                radius_meters REAL DEFAULT 100.0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS student_radar_pings (
                session_id INTEGER NOT NULL,
                student_id INTEGER NOT NULL,
                roll_number TEXT NOT NULL,
                name TEXT NOT NULL,
                distance_meters REAL,
                allowed INTEGER DEFAULT 0,
                accuracy REAL,
                pinged_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (session_id, student_id)
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS timetable_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                course TEXT NOT NULL,
                year TEXT NOT NULL,
                division TEXT NOT NULL,
                day_of_week TEXT NOT NULL,
                time_slot TEXT NOT NULL,
                subject TEXT NOT NULL,
                faculty_name TEXT DEFAULT '',
                teacher_db_id INTEGER,
                room TEXT DEFAULT '',
                lecture_type TEXT DEFAULT 'Lecture',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cols = [r[1] for r in conn.execute("PRAGMA table_info(timetable_entries)").fetchall()]
        if "lecture_type" not in cols:
            conn.execute("ALTER TABLE timetable_entries ADD COLUMN lecture_type TEXT DEFAULT 'Lecture'")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS leave_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                student_id INTEGER NOT NULL,
                roll_number TEXT NOT NULL,
                student_name TEXT NOT NULL,
                course TEXT NOT NULL,
                year TEXT NOT NULL,
                division TEXT NOT NULL,
                subject TEXT NOT NULL,
                leave_date TEXT NOT NULL,
                reason TEXT NOT NULL,
                status TEXT DEFAULT 'Pending',
                reviewed_by TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS holidays (
                holiday_date TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS admin_audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                action TEXT NOT NULL,
                target TEXT DEFAULT '',
                details TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.commit()


def log_admin_audit(action: str, target: str = "", details: str = ""):
    try:
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "INSERT INTO admin_audit_logs (action, target, details) VALUES (?, ?, ?)",
                (action, target, details),
            )
            conn.commit()
    except Exception:
        pass


def load_persisted_sessions():
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT token, user_json, liveness_json FROM web_sessions").fetchall()
    for row in rows:
        try:
            SESSIONS[row["token"]] = {
                "user": json.loads(row["user_json"]),
                "liveness_challenges": json.loads(row["liveness_json"] or "{}"),
            }
        except Exception:
            pass


def save_persisted_session(token: str, sess: dict):
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.execute(
            """
            INSERT INTO web_sessions (token, user_json, liveness_json)
            VALUES (?, ?, ?)
            ON CONFLICT(token) DO UPDATE SET
                user_json = excluded.user_json,
                liveness_json = excluded.liveness_json
            """,
            (token, json.dumps(sess["user"]), json.dumps(sess.get("liveness_challenges", {}))),
        )
        conn.commit()


def delete_persisted_session(token: str):
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.execute("DELETE FROM web_sessions WHERE token = ?", (token,))
        conn.commit()


def get_session_radar(session_id: int) -> dict:
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT enabled, latitude, longitude, radius_meters FROM session_radar WHERE session_id = ?",
            (int(session_id),),
        ).fetchone()
    if not row:
        return {"enabled": False, "latitude": None, "longitude": None, "radius_meters": 100.0}
    return {
        "enabled": bool(row["enabled"]),
        "latitude": row["latitude"],
        "longitude": row["longitude"],
        "radius_meters": float(row["radius_meters"] or 100.0),
    }


def set_session_radar(session_id: int, enabled: bool, latitude, longitude, radius_meters: float):
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.execute(
            """
            INSERT INTO session_radar (session_id, enabled, latitude, longitude, radius_meters, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(session_id) DO UPDATE SET
                enabled = excluded.enabled,
                latitude = excluded.latitude,
                longitude = excluded.longitude,
                radius_meters = excluded.radius_meters,
                updated_at = CURRENT_TIMESTAMP
            """,
            (int(session_id), 1 if enabled else 0, latitude, longitude, float(radius_meters)),
        )
        conn.commit()


class BaseAPIHandler(tornado.web.RequestHandler):
    def set_default_headers(self):
        self.set_header("Content-Type", "application/json; charset=utf-8")
        self.set_header("Cache-Control", "no-store")

    def write_json(self, data, status=200):
        self.set_status(status)
        self.finish(json_dumps(data))

    def read_json(self) -> dict:
        if not self.request.body:
            return {}
        return json.loads(self.request.body.decode("utf-8"))

    def get_session_token(self) -> str | None:
        auth_header = self.request.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
            return auth_header[7:].strip()
        return self.get_cookie("att_session")

    def get_current_session(self) -> dict | None:
        token = self.get_session_token()
        if not token:
            return None
        return SESSIONS.get(token)

    def require_role(self, allowed_roles: list[str] | None = None) -> dict | None:
        sess = self.get_current_session()
        if not sess:
            self.write_json({"error": "Authentication required"}, 401)
            return None
        if allowed_roles and sess["user"]["role"] not in allowed_roles:
            self.write_json({"error": "Forbidden"}, 403)
            return None
        return sess


# ── Auth Handlers ──────────────────────────────────────────────

class AuthMeHandler(BaseAPIHandler):
    def get(self):
        sess = self.get_current_session()
        if not sess:
            self.write_json({"authenticated": False, "user": None}, 200)
            return
        self.write_json({"authenticated": True, "user": sess["user"]})


class AuthLoginHandler(BaseAPIHandler):
    def post(self):
        client_ip = self.request.remote_ip or "unknown"
        ok, retry = check_rate_limit(f"login:{client_ip}", max_attempts=15, window_sec=60)
        if not ok:
            self.write_json({"success": False, "message": f"Too many login attempts. Try again in {retry}s."}, 429)
            return

        body = self.read_json()
        role = (body.get("role") or "").strip().lower()
        identifier = (body.get("id") or "").strip()
        password = body.get("password") or ""

        if role == "student":
            if not identifier or not password:
                self.write_json({"success": False, "message": "Please fill all fields"}, 400)
                return
            student = db.get_student_by_roll(identifier)
            if not student:
                self.write_json({"success": False, "message": "Roll number not found"}, 401)
                return
            if not auth.verify_password(student["password_hash"], password):
                self.write_json({"success": False, "message": "Incorrect password"}, 401)
                return
            user = {
                "role": "student",
                "id": student["roll_number"],
                "name": student["name"],
                "email": student["email"],
                "student_db_id": student["id"],
                "teacher_db_id": None,
            }
            message = f"Welcome {student['name']}!"

        elif role == "teacher":
            if not identifier or not password:
                self.write_json({"success": False, "message": "Please fill all fields"}, 400)
                return
            teacher = db.get_teacher_by_id(identifier)
            if not teacher:
                self.write_json({"success": False, "message": "Teacher ID not found"}, 401)
                return
            if not auth.verify_password(teacher["password_hash"], password):
                self.write_json({"success": False, "message": "Incorrect password"}, 401)
                return
            user = {
                "role": "teacher",
                "id": teacher["teacher_id"],
                "name": teacher["name"],
                "email": teacher["email"],
                "student_db_id": None,
                "teacher_db_id": teacher["id"],
            }
            message = f"Welcome {teacher['name']}!"

        elif role == "admin":
            if not password:
                self.write_json({"success": False, "message": "Please enter password"}, 400)
                return
            admin_hash = hashlib.sha256("admin123".encode()).hexdigest()
            if not auth.verify_password(admin_hash, password):
                self.write_json({"success": False, "message": "Incorrect admin password"}, 401)
                return
            user = {
                "role": "admin",
                "id": "admin",
                "name": "Administrator",
                "email": None,
                "student_db_id": None,
                "teacher_db_id": None,
            }
            message = "Welcome Administrator!"
        else:
            self.write_json({"success": False, "message": "Invalid role"}, 400)
            return

        token = secrets.token_urlsafe(32)
        SESSIONS[token] = {"user": user, "liveness_challenges": {}}
        save_persisted_session(token, SESSIONS[token])
        import builtins as _bi
        _https = getattr(_bi, "_ATTENDANCE_HTTPS", False)
        # On Railway, Tornado itself runs HTTP (TLS terminated by proxy),
        # so we only set secure=True when we have local SSL certs.
        _local_ssl = bool(os.environ.get("SSL_CERT")) and bool(os.environ.get("SSL_KEY"))
        self.set_cookie("att_session", token, httponly=True, path="/", samesite="Lax", secure=_local_ssl)
        self.write_json({"success": True, "message": message, "user": user, "token": token})


class AuthLogoutHandler(BaseAPIHandler):
    def post(self):
        token = self.get_session_token()
        if token and token in SESSIONS:
            del SESSIONS[token]
        if token:
            delete_persisted_session(token)
        self.clear_cookie("att_session", path="/")
        self.write_json({"success": True})


class AuthChangePasswordHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["student", "teacher"])
        if not sess:
            return
        body = self.read_json()
        current_pw = body.get("current_password") or ""
        new_pw = body.get("new_password") or ""
        if not current_pw or len(new_pw) < 6:
            self.write_json({"success": False, "message": "New password must be at least 6 characters."}, 400)
            return

        role = sess["user"]["role"]
        if role == "student":
            record = db.get_student_by_roll(sess["user"]["id"])
            table = "students"
            row_id = record["id"] if record else None
        else:
            record = db.get_teacher_by_id(sess["user"]["id"])
            table = "teachers"
            row_id = record["id"] if record else None

        if not record or not auth.verify_password(record["password_hash"], current_pw):
            self.write_json({"success": False, "message": "Current password is incorrect."}, 401)
            return

        new_hash = auth.hash_password(new_pw)
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(f"UPDATE {table} SET password_hash = ? WHERE id = ?", (new_hash, int(row_id)))
            conn.commit()
        self.write_json({"success": True, "message": "Password updated successfully!"})


# ── Student Handlers ───────────────────────────────────────────

class StudentProfileHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student:
            self.write_json({"error": "Student not found"}, 404)
            return
        self.write_json({"student": sanitize_student(student)})


class StudentRegisterFaceHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student:
            self.write_json({"error": "Student not found"}, 404)
            return

        body = self.read_json()
        images_data = body.get("images") or ([body.get("image")] if body.get("image") else [])
        if not images_data:
            self.write_json({"success": False, "message": "No image provided"}, 400)
            return

        try:
            encodings = []
            for img_b64 in images_data[:5]:
                img = decode_base64_image(img_b64)
                img.thumbnail((640, 640))
                enc = face_engine.extract_face_encoding(img)
                if enc is not None:
                    encodings.append(enc)
            if encodings:
                avg_enc = np.mean(encodings, axis=0)
                avg_enc = (avg_enc - avg_enc.mean()) / (avg_enc.std() + 1e-8)
                db.update_student_face_encoding(student["id"], avg_enc)
                self.write_json({
                    "success": True,
                    "message": f"Face registered successfully! ({len(encodings)} frame(s) averaged)"
                })
            else:
                diag_errs = []
                try:
                    diag_errs = st.session_state.get("face_diagnostic_errors", [])
                except Exception:
                    pass
                self.write_json({
                    "success": False,
                    "message": "No face detected. Please look directly at the camera in good lighting.",
                    "diagnostics": diag_errs,
                }, 400)
        except Exception as e:
            self.write_json({"success": False, "message": f"Error processing image: {str(e)}"}, 500)


class StudentActiveSessionsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        db.expire_old_sessions()
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student:
            self.write_json({"error": "Student not found"}, 404)
            return

        has_face = student.get("face_encoding") is not None
        sessions = db.get_student_active_sessions(
            student["course"], student["year"], student["division"]
        ) or []

        enriched = []
        for s in sessions:
            already_marked = db.check_attendance_exists(s["id"], student["id"])
            remaining = None
            try:
                start_dt = s["start_time"]
                if isinstance(start_dt, str):
                    start_dt = datetime.fromisoformat(start_dt.replace("Z", ""))
                remaining = utils.get_time_remaining(start_dt, int(s.get("duration_minutes", 5)))
            except Exception:
                pass
            enriched.append({
                "id": s["id"],
                "subject": s["subject"],
                "course": s["course"],
                "year": s["year"],
                "division": s["division"],
                "start_time": str(s.get("start_time", "")),
                "duration_minutes": s.get("duration_minutes"),
                "already_marked": bool(already_marked),
                "remaining": remaining,
                "radar": get_session_radar(s["id"]),
            })

        self.write_json({"has_face": has_face, "sessions": enriched})


class StudentVerifyPinHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        ok, retry = check_rate_limit(f"pin:{sess['user']['id']}", max_attempts=12, window_sec=60)
        if not ok:
            self.write_json({"valid": False, "message": f"Too many PIN attempts. Wait {retry}s."}, 429)
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student:
            self.write_json({"error": "Student not found"}, 404)
            return

        body = self.read_json()
        session_id = body.get("session_id")
        pin = str(body.get("pin") or "").strip()

        sessions = db.get_student_active_sessions(
            student["course"], student["year"], student["division"]
        ) or []
        target = next((s for s in sessions if s["id"] == session_id), None)
        if not target:
            self.write_json({"valid": False, "message": "Session not found or expired"}, 404)
            return

        if pin != str(target["session_pin"]).strip():
            self.write_json({"valid": False, "message": "Incorrect PIN"}, 400)
            return

        already_marked = db.check_attendance_exists(target["id"], student["id"])
        if already_marked:
            self.write_json({
                "valid": True,
                "already_marked": True,
                "message": "Attendance already marked for this session"
            })
            return

        challenges = sess.setdefault("liveness_challenges", {})
        if session_id not in challenges:
            challenges[session_id] = liveness.generate_liveness_challenge()

        self.write_json({
            "valid": True,
            "already_marked": False,
            "challenge_fingers": challenges[session_id],
        })


class StudentCheckRadarHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        body = self.read_json()
        session_id = body.get("session_id")
        lat = body.get("latitude")
        lon = body.get("longitude")
        accuracy = body.get("accuracy")
        if session_id is None:
            self.write_json({"allowed": False, "message": "Missing session_id"}, 400)
            return

        radar = get_session_radar(int(session_id))
        if not radar["enabled"]:
            self.write_json({"enabled": False, "allowed": True, "distance_meters": 0, "radius_meters": 0})
            return

        if lat is None or lon is None:
            self.write_json({"enabled": True, "allowed": False, "message": "Location coordinates are required"}, 400)
            return

        if radar["latitude"] is None or radar["longitude"] is None:
            self.write_json({"enabled": True, "allowed": False, "message": "Teacher has not set radar center coordinates"}, 400)
            return

        distance = geo_utils.calculate_haversine_distance(
            float(radar["latitude"]), float(radar["longitude"]), float(lat), float(lon)
        )
        acc_buffer = min(max(0.0, float(accuracy)) * 0.5, 150.0) if accuracy is not None else 0.0
        effective_radius = float(radar["radius_meters"]) + acc_buffer
        allowed = distance <= effective_radius

        if student:
            with sqlite3.connect(db.DB_PATH) as conn:
                conn.execute(
                    """
                    INSERT INTO student_radar_pings (session_id, student_id, roll_number, name, distance_meters, allowed, accuracy, pinged_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                    ON CONFLICT(session_id, student_id) DO UPDATE SET
                        distance_meters = excluded.distance_meters,
                        allowed = excluded.allowed,
                        accuracy = excluded.accuracy,
                        pinged_at = CURRENT_TIMESTAMP
                    """,
                    (int(session_id), student["id"], student["roll_number"], student["name"], round(distance, 1), 1 if allowed else 0, float(accuracy) if accuracy is not None else None),
                )
                conn.commit()

        self.write_json({
            "enabled": True,
            "allowed": allowed,
            "distance_meters": round(distance, 1),
            "radius_meters": radar["radius_meters"],
            "effective_radius_meters": round(effective_radius, 1),
            "radar_latitude": radar["latitude"],
            "radar_longitude": radar["longitude"],
            "message": "Inside radar zone" if allowed else f"Outside radar zone ({round(distance, 1)}m away, max {int(radar['radius_meters'])}m allowed)",
        })


class StudentMarkAttendanceHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student or student.get("face_encoding") is None:
            self.write_json({"success": False, "message": "Face not registered"}, 400)
            return

        body = self.read_json()
        session_id = body.get("session_id")
        pin = str(body.get("pin") or "").strip()
        image_data = body.get("image")

        sessions = db.get_student_active_sessions(
            student["course"], student["year"], student["division"]
        ) or []
        target = next((s for s in sessions if s["id"] == session_id), None)
        if not target:
            self.write_json({"success": False, "message": "Session not found or expired"}, 404)
            return

        if pin != str(target["session_pin"]).strip():
            self.write_json({"success": False, "message": "Incorrect PIN"}, 400)
            return

        if db.check_attendance_exists(target["id"], student["id"]):
            self.write_json({"success": False, "already_marked": True, "message": "Attendance already marked for this session"}, 400)
            return

        radar = get_session_radar(target["id"])
        if radar["enabled"]:
            lat = body.get("latitude")
            lon = body.get("longitude")
            accuracy = body.get("accuracy")
            if lat is None or lon is None:
                self.write_json({
                    "success": False,
                    "message": "Location access is required for this radar-enabled session."
                }, 400)
                return
            if radar["latitude"] is None or radar["longitude"] is None:
                self.write_json({
                    "success": False,
                    "message": "Teacher radar coordinates are not configured."
                }, 400)
                return
            distance = geo_utils.calculate_haversine_distance(
                float(radar["latitude"]), float(radar["longitude"]), float(lat), float(lon)
            )
            acc_buffer = min(max(0.0, float(accuracy)) * 0.5, 150.0) if accuracy is not None else 0.0
            effective_radius = float(radar["radius_meters"]) + acc_buffer
            if distance > effective_radius:
                self.write_json({
                    "success": False,
                    "message": f"You are outside the radar zone ({round(distance, 1)}m away, max {int(radar['radius_meters'])}m allowed)."
                }, 403)
                return

        challenges = sess.setdefault("liveness_challenges", {})
        challenge_fingers = challenges.get(session_id)
        if challenge_fingers is None:
            challenge_fingers = liveness.generate_liveness_challenge()
            challenges[session_id] = challenge_fingers

        images_data = body.get("images") or ([image_data] if image_data else [])
        if not images_data:
            self.write_json({"success": False, "message": "No camera image provided"}, 400)
            return

        try:
            matched = False
            last_fingers = -1
            face_found = False
            best_sim = None
            TOL = 0.82

            for img_b64 in images_data[:5]:
                img = decode_base64_image(img_b64)
                img_array = np.array(img.convert("RGB"))
                detected_fingers = liveness.count_fingers(img_array)
                if detected_fingers != -1:
                    last_fingers = detected_fingers
                if detected_fingers != challenge_fingers:
                    continue

                img.thumbnail((640, 640))
                encoding = face_engine.extract_face_encoding(img)
                if encoding is None:
                    continue
                face_found = True

                try:
                    s_arr = np.array(student["face_encoding"], dtype=np.float64)
                    c_arr = np.array(encoding, dtype=np.float64)
                    if s_arr.shape == c_arr.shape:
                        sim = float(np.dot(s_arr, c_arr) / (np.linalg.norm(s_arr) * np.linalg.norm(c_arr) + 1e-8))
                        if best_sim is None or sim > best_sim:
                            best_sim = sim
                except Exception:
                    pass

                if face_engine.verify_face(student["face_encoding"], encoding, tolerance=TOL):
                    matched = True
                    break

            if not matched:
                if last_fingers == -1:
                    self.write_json({
                        "success": False,
                        "message": "No hand detected. Please hold up your fingers visibly in the camera."
                    }, 400)
                    return
                if not face_found and last_fingers != challenge_fingers:
                    self.write_json({
                        "success": False,
                        "message": f"Liveness failed! Expected {challenge_fingers} fingers, but detected {last_fingers}."
                    }, 400)
                    return
                if not face_found:
                    self.write_json({
                        "success": False,
                        "message": "No face detected. Look directly at the camera."
                    }, 400)
                    return
                detail = f" (match score: {round(best_sim * 100, 1)}%, need {int(TOL * 100)}%)" if best_sim is not None else ""
                self.write_json({
                    "success": False,
                    "message": f"Face does not match registered student{detail}. Center your face in the oval in good lighting, or re-register your face in Profile."
                }, 400)
                return

            success, msg = db.mark_attendance(
                target["id"], student["id"], student["roll_number"], "face_verified"
            )
            if success:
                challenges.pop(session_id, None)
                self.write_json({"success": True, "message": "Attendance marked successfully!"})
            else:
                self.write_json({"success": False, "message": msg}, 400)
        except Exception as e:
            self.write_json({"success": False, "message": f"Verification error: {str(e)}"}, 500)


class StudentAttendanceHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        records = db.get_student_attendance_by_roll(sess["user"]["id"]) or []
        student = db.get_student_by_roll(sess["user"]["id"])
        subject_summary = []
        if student:
            import math
            if db.is_supabase():
                try:
                    # Get all sessions for this class
                    ses_res = db._supabase.table("sessions").select("id,subject").eq("course", student["course"]).eq("year", student["year"]).eq("division", student["division"]).execute()
                    all_sessions = ses_res.data or []
                    # Get attended sessions for this student
                    att_res = db._supabase.table("attendance").select("session_id").eq("student_id", student["id"]).execute()
                    attended_ids = {a["session_id"] for a in (att_res.data or [])}
                    # Build per-subject summary
                    from collections import defaultdict
                    subj_map = defaultdict(lambda: {"conducted": 0, "attended": 0})
                    for s in all_sessions:
                        subj_map[s["subject"]]["conducted"] += 1
                        if s["id"] in attended_ids:
                            subj_map[s["subject"]]["attended"] += 1
                    for subj, counts in sorted(subj_map.items()):
                        cond = counts["conducted"]
                        att = counts["attended"]
                        pct = round((att / cond) * 100, 1) if cond > 0 else 0.0
                        needed = max(0, math.ceil(3 * cond - 4 * att)) if cond > 0 and pct < 75.0 else 0
                        subject_summary.append({"subject": subj, "conducted": cond, "attended": att, "missed": max(0, cond - att), "percentage": pct, "classes_needed_for_75": needed})
                except Exception as e:
                    subject_summary = []
            else:
                try:
                    with sqlite3.connect(db.DB_PATH) as conn:
                        conn.row_factory = sqlite3.Row
                        rows = conn.execute(
                            """
                            SELECT ses.subject,
                                   COUNT(DISTINCT ses.id) AS conducted,
                                   COUNT(DISTINCT att.id) AS attended
                            FROM sessions ses
                            LEFT JOIN attendance att
                              ON att.session_id = ses.id AND att.student_id = ?
                            WHERE ses.course = ? AND ses.year = ? AND ses.division = ?
                            GROUP BY ses.subject
                            ORDER BY ses.subject ASC
                            """,
                            (student["id"], student["course"], student["year"], student["division"]),
                        ).fetchall()
                    for r in rows:
                        cond = r["conducted"] or 0
                        att = r["attended"] or 0
                        pct = round((att / cond) * 100, 1) if cond > 0 else 0.0
                        needed = max(0, math.ceil(3 * cond - 4 * att)) if cond > 0 and pct < 75.0 else 0
                        subject_summary.append({"subject": r["subject"], "conducted": cond, "attended": att, "missed": max(0, cond - att), "percentage": pct, "classes_needed_for_75": needed})
                except Exception:
                    subject_summary = []
                subject_summary.append({
                    "subject": r["subject"],
                    "conducted": cond,
                    "attended": att,
                    "missed": max(0, cond - att),
                    "percentage": pct,
                    "classes_needed_for_75": needed,
                })
        self.write_json({"records": records, "subject_summary": subject_summary})


class StudentLeaveRequestsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student:
            self.write_json({"requests": []})
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT * FROM leave_requests WHERE student_id = ? ORDER BY id DESC",
                (student["id"],),
            ).fetchall()
        self.write_json({"requests": [dict(r) for r in rows]})

    def post(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student:
            self.write_json({"success": False, "message": "Student not found"}, 404)
            return
        body = self.read_json()
        subject = (body.get("subject") or "").strip()
        leave_date = (body.get("leave_date") or "").strip()
        reason = (body.get("reason") or "").strip()
        if not all([subject, leave_date, reason]):
            self.write_json({"success": False, "message": "Subject, date, and reason are required."}, 400)
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                """
                INSERT INTO leave_requests (student_id, roll_number, student_name, course, year, division, subject, leave_date, reason)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (student["id"], student["roll_number"], student["name"], student["course"], student["year"], student["division"], subject, leave_date, reason),
            )
            conn.commit()
        self.write_json({"success": True, "message": "Leave / medical note submitted!"})


class TeacherLeaveRequestsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        assignments = db.get_teacher_assignments(int(sess["user"]["teacher_db_id"])) or []
        assign_courses = {(a["course"], a["year"], a["division"]) for a in assignments}
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute("SELECT * FROM leave_requests ORDER BY id DESC LIMIT 100").fetchall()
        filtered = [
            dict(r) for r in rows
            if not assign_courses or (r["course"], r["year"], r["division"]) in assign_courses
        ]
        self.write_json({"requests": filtered})

    def post(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        body = self.read_json()
        req_id = body.get("id")
        status = body.get("status")
        if req_id is None or status not in ("Approved", "Rejected"):
            self.write_json({"success": False, "message": "Valid request id and status (Approved/Rejected) required."}, 400)
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "UPDATE leave_requests SET status = ?, reviewed_by = ? WHERE id = ?",
                (status, sess["user"]["name"], int(req_id)),
            )
            conn.commit()
        self.write_json({"success": True, "message": f"Leave request {status.lower()}!"})


# ── Teacher Handlers ───────────────────────────────────────────

class TeacherAssignmentsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        assignments = db.get_teacher_assignments(sess["user"]["teacher_db_id"]) or []
        self.write_json({"assignments": assignments})


class TeacherSessionsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        db.expire_old_sessions()
        limit = int(self.get_argument("limit", "100"))
        with_summary = self.get_argument("with_summary", "1") == "1"
        sessions = db.get_sessions_by_teacher(sess["user"]["teacher_db_id"], limit=limit) or []
        result = []
        for s in sessions:
            item = dict(s)
            if with_summary:
                item["summary"] = db.get_attendance_summary(s["id"]) or {"total": 0, "attended": 0, "absent": 0}
            if s.get("status") == "active":
                try:
                    start_dt = s["start_time"]
                    if isinstance(start_dt, str):
                        start_dt = datetime.fromisoformat(start_dt.replace("Z", ""))
                    item["remaining"] = utils.get_time_remaining(start_dt, int(s.get("duration_minutes", 5)))
                except Exception:
                    item["remaining"] = None
            item["radar"] = get_session_radar(s["id"])
            result.append(item)
        self.write_json({"sessions": result})

    def post(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        body = self.read_json()
        course = body.get("course")
        year = body.get("year")
        division = body.get("division")
        subject = body.get("subject")
        duration = int(body.get("duration_minutes", 5))

        if not all([course, year, division, subject]) or duration < 1 or duration > 180:
            self.write_json({"success": False, "message": "Invalid session parameters"}, 400)
            return

        radar_enabled = bool(body.get("radar_enabled", False))
        radar_lat = body.get("radar_lat")
        radar_lon = body.get("radar_lon")
        radar_radius = float(body.get("radar_radius") or 100.0)
        if radar_enabled and (radar_lat is None or radar_lon is None):
            self.write_json({"success": False, "message": "Please capture or enter radar coordinates"}, 400)
            return

        session_pin = utils.generate_pin(length=4)
        session_id = db.create_session(
            teacher_db_id=int(sess["user"]["teacher_db_id"]),
            course=course,
            year=year,
            division=division,
            subject=subject,
            session_pin=session_pin,
            duration_minutes=duration,
        )
        if radar_enabled:
            set_session_radar(session_id, True, float(radar_lat), float(radar_lon), radar_radius)
        self.write_json({
            "success": True,
            "session_id": session_id,
            "session_pin": session_pin,
            "radar": get_session_radar(session_id),
            "message": "Session started successfully!"
        })


class TeacherSessionRadarHandler(BaseAPIHandler):
    def post(self, session_id):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        body = self.read_json()
        enabled = bool(body.get("enabled", True))
        lat = body.get("latitude")
        lon = body.get("longitude")
        radius = float(body.get("radius_meters") or 100.0)
        if enabled and (lat is None or lon is None):
            self.write_json({"success": False, "message": "Location coordinates required to start radar"}, 400)
            return
        set_session_radar(
            int(session_id),
            enabled,
            float(lat) if lat is not None else None,
            float(lon) if lon is not None else None,
            radius,
        )
        self.write_json({
            "success": True,
            "radar": get_session_radar(int(session_id)),
            "message": "Radar started" if enabled else "Radar stopped",
        })


class TeacherEndSessionHandler(BaseAPIHandler):
    def post(self, session_id):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        db.end_session(int(session_id))
        self.write_json({"success": True, "message": "Session ended"})


class TeacherExtendSessionHandler(BaseAPIHandler):
    def post(self, session_id):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        body = self.read_json()
        minutes = int(body.get("minutes") or 5)
        if minutes < 1 or minutes > 60:
            self.write_json({"success": False, "message": "Extension must be between 1 and 60 minutes."}, 400)
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "UPDATE sessions SET duration_minutes = duration_minutes + ? WHERE id = ? AND status = 'active'",
                (minutes, int(session_id)),
            )
            conn.commit()
        self.write_json({"success": True, "message": f"Session extended by +{minutes} minutes!"})


class TeacherManualMarkHandler(BaseAPIHandler):
    def post(self, session_id):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        body = self.read_json()
        roll_number = (body.get("roll_number") or "").strip()
        if not roll_number:
            self.write_json({"success": False, "message": "Roll number is required."}, 400)
            return
        student = db.get_student_by_roll(roll_number)
        if not student:
            self.write_json({"success": False, "message": "Student not found."}, 404)
            return
        sid = int(session_id)
        if db.check_attendance_exists(sid, student["id"]):
            self.write_json({"success": False, "message": "Student already marked present."}, 400)
            return
        ok, msg = db.mark_attendance(sid, student["id"], student["roll_number"], "manual_teacher")
        if ok:
            self.write_json({"success": True, "message": f"Marked {student['name']} ({student['roll_number']}) present!"})
        else:
            self.write_json({"success": False, "message": msg}, 400)


def get_absent_students_for_session(session_id: int) -> list[dict]:
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        ses = conn.execute("SELECT course, year, division FROM sessions WHERE id = ?", (int(session_id),)).fetchone()
        if not ses:
            return []
        rows = conn.execute(
            """
            SELECT st.id AS student_id, st.roll_number, st.name
            FROM students st
            WHERE st.course = ? AND st.year = ? AND st.division = ? AND st.is_active = 1
              AND st.id NOT IN (SELECT student_id FROM attendance WHERE session_id = ?)
            ORDER BY st.roll_number ASC
            """,
            (ses["course"], ses["year"], ses["division"], int(session_id)),
        ).fetchall()
    return [dict(r) for r in rows]


class TeacherSessionAttendanceHandler(BaseAPIHandler):
    def get(self, session_id):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        sid = int(session_id)
        details = db.get_attendance_by_session(sid) or []
        absent = get_absent_students_for_session(sid)
        self.write_json({"records": details, "absent_students": absent})


class TeacherRadarPresetsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT id, name, latitude, longitude, radius_meters FROM radar_presets WHERE teacher_db_id = ? ORDER BY name ASC",
                (int(sess["user"]["teacher_db_id"]),),
            ).fetchall()
        self.write_json({"presets": [dict(r) for r in rows]})

    def post(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        body = self.read_json()
        name = (body.get("name") or "").strip()
        lat = body.get("latitude")
        lon = body.get("longitude")
        radius = float(body.get("radius_meters") or 100.0)
        if not name or lat is None or lon is None:
            self.write_json({"success": False, "message": "Preset name and coordinates are required."}, 400)
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "INSERT INTO radar_presets (teacher_db_id, name, latitude, longitude, radius_meters) VALUES (?, ?, ?, ?, ?)",
                (int(sess["user"]["teacher_db_id"]), name, float(lat), float(lon), radius),
            )
            conn.commit()
        self.write_json({"success": True, "message": f"Saved preset '{name}'"})

    def delete(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        preset_id = self.get_argument("id", "")
        if not preset_id:
            self.write_json({"success": False, "message": "Missing preset id"}, 400)
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "DELETE FROM radar_presets WHERE id = ? AND teacher_db_id = ?",
                (int(preset_id), int(sess["user"]["teacher_db_id"])),
            )
            conn.commit()
        self.write_json({"success": True, "message": "Preset deleted"})


class TeacherSessionLiveHandler(BaseAPIHandler):
    def get(self, session_id):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        sid = int(session_id)
        summary = db.get_attendance_summary(sid) or {"total": 0, "attended": 0, "absent": 0}
        marked = db.get_attendance_by_session(sid) or []
        radar = get_session_radar(sid)
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            pings = conn.execute(
                "SELECT roll_number, name, distance_meters, allowed, accuracy, pinged_at FROM student_radar_pings WHERE session_id = ? ORDER BY pinged_at DESC",
                (sid,),
            ).fetchall()
        self.write_json({
            "summary": summary,
            "radar": radar,
            "marked": marked,
            "absent_students": get_absent_students_for_session(sid),
            "pings": [dict(p) for p in pings],
        })


class TeacherDefaultersHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        threshold = float(self.get_argument("threshold", "75"))
        teacher_db_id = int(sess["user"]["teacher_db_id"])
        items = []
        if db.is_supabase():
            try:
                from collections import defaultdict
                ses_res = db._supabase.table("sessions").select("id,course,year,division").eq("teacher_id", teacher_db_id).execute()
                teacher_sessions = ses_res.data or []
                if teacher_sessions:
                    att_res = db._supabase.table("attendance").select("session_id,student_id").execute()
                    all_att = att_res.data or []
                    att_by_student = defaultdict(set)
                    for a in all_att:
                        att_by_student[a["student_id"]].add(a["session_id"])
                    stu_res = db._supabase.table("students").select("id,roll_number,name,course,year,division").eq("is_active", True).execute()
                    for s in (stu_res.data or []):
                        matching = [se["id"] for se in teacher_sessions if se["course"] == s["course"] and se["year"] == s["year"] and se["division"] == s["division"]]
                        tot = len(matching)
                        att = len(att_by_student[s["id"]] & set(matching))
                        pct = round((att / tot) * 100, 1) if tot > 0 else 0.0
                        items.append({"roll_number": s["roll_number"], "name": s["name"], "course": s["course"], "year": s["year"], "division": s["division"], "total_sessions": tot, "attended_sessions": att, "percentage": pct, "is_defaulter": tot > 0 and pct < threshold})
            except Exception:
                items = []
        else:
            try:
                with sqlite3.connect(db.DB_PATH) as conn:
                    conn.row_factory = sqlite3.Row
                    rows = conn.execute(
                        """
                        SELECT st.roll_number, st.name, st.course, st.year, st.division,
                               COUNT(DISTINCT ses.id) AS total_sessions,
                               COUNT(DISTINCT att.id) AS attended_sessions
                        FROM students st
                        JOIN sessions ses
                          ON st.course = ses.course AND st.year = ses.year AND st.division = ses.division
                        LEFT JOIN attendance att
                          ON att.session_id = ses.id AND att.student_id = st.id
                        WHERE ses.teacher_id = ? AND st.is_active = 1
                        GROUP BY st.id
                        ORDER BY st.roll_number ASC
                        """,
                        (teacher_db_id,),
                    ).fetchall()
                for r in rows:
                    tot = r["total_sessions"] or 0
                    att = r["attended_sessions"] or 0
                    pct = round((att / tot) * 100, 1) if tot > 0 else 0.0
                    items.append({"roll_number": r["roll_number"], "name": r["name"], "course": r["course"], "year": r["year"], "division": r["division"], "total_sessions": tot, "attended_sessions": att, "percentage": pct, "is_defaulter": tot > 0 and pct < threshold})
            except Exception:
                items = []
        self.write_json({"threshold": threshold, "students": items})


# ── Admin Handlers ─────────────────────────────────────────────

class AdminOverviewHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        db.expire_old_sessions()
        stats = db.get_admin_stats()
        students = [sanitize_student(s) for s in (db.get_all_students() or [])]
        status_dist = db.get_attendance_status_distribution() or []
        recent_raw = db.get_recent_sessions_with_teacher(limit=10) or []
        recent = []
        for r in recent_raw:
            summary = db.get_attendance_summary(r["id"]) or {"attended": 0, "total": 0}
            recent.append({
                "id": r["id"],
                "teacher": r.get("name", ""),
                "subject": r.get("subject", ""),
                "course": r.get("course", ""),
                "started": utils.format_datetime(r.get("start_time")),
                "status": r.get("status", ""),
                "attended": summary.get("attended", 0),
                "total": summary.get("total", 0),
            })
        if db.is_supabase():
            try:
                active_res = db._supabase.table("sessions").select("*, teachers(name)").eq("status", "active").order("id", desc=True).execute()
                active_raw_list = active_res.data or []
                active_list = []
                for a in active_raw_list:
                    item = dict(a)
                    item["teacher_name"] = (a.get("teachers") or {}).get("name", "")
                    item.pop("teachers", None)
                    item["radar"] = get_session_radar(a["id"])
                    active_list.append(item)
                # pending leaves via Supabase
                lr_res = db._supabase.table("leave_requests").select("id").eq("status", "Pending").execute()
                pending_leaves = len(lr_res.data or [])
            except Exception as e:
                active_list = []
                pending_leaves = 0
        else:
            try:
                with sqlite3.connect(db.DB_PATH) as conn:
                    conn.row_factory = sqlite3.Row
                    active_raw = conn.execute(
                        """
                        SELECT s.id, s.subject, s.course, s.year, s.division, s.session_pin, s.start_time, s.duration_minutes, t.name AS teacher_name
                        FROM sessions s
                        LEFT JOIN teachers t ON t.id = s.teacher_id
                        WHERE s.status = 'active'
                        ORDER BY s.id DESC
                        """
                    ).fetchall()
                    pending_leaves = conn.execute("SELECT COUNT(*) FROM leave_requests WHERE status = 'Pending'").fetchone()[0]
                active_list = []
                for a in active_raw:
                    item = dict(a)
                    item["radar"] = get_session_radar(a["id"])
                    active_list.append(item)
            except Exception:
                active_list = []
                pending_leaves = 0
        self.write_json({
            "stats": stats,
            "students": students,
            "status_distribution": status_dist,
            "recent_sessions": recent,
            "active_sessions_list": active_list,
            "pending_leaves": pending_leaves,
        })


class AdminOptionsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        courses, years, divisions = utils.get_course_year_division_options()
        self.write_json({"courses": courses, "years": years, "divisions": divisions})


class AdminStudentsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        students = [sanitize_student(s) for s in (db.get_all_students() or [])]
        self.write_json({"students": students})

    def post(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        roll_number = (body.get("roll_number") or "").strip()
        name = (body.get("name") or "").strip()
        email = (body.get("email") or "").strip()
        phone = (body.get("phone") or "").strip()
        password = body.get("password") or ""
        course = body.get("course") or ""
        year = body.get("year") or ""
        division = body.get("division") or ""

        if not all([roll_number, name, email, phone, password, course, year, division]):
            self.write_json({"success": False, "message": "Please fill all fields"}, 400)
            return

        password_hash = auth.hash_password(password)
        success, msg = db.add_student(
            roll_number=roll_number,
            name=name,
            email=email,
            course=course,
            year=year,
            division=division,
            phone=phone,
            password_hash=password_hash,
            face_encoding=None,
        )
        if success:
            log_admin_audit("ADD_STUDENT", roll_number, name)
            self.write_json({"success": True, "message": f"Student added: {roll_number}"})
        else:
            friendly = msg
            if "students.email" in str(msg):
                friendly = f"Email '{email}' is already registered to another student. Please use a different email."
            elif "students.roll_number" in str(msg):
                friendly = f"Roll number '{roll_number}' is already registered."
            self.write_json({"success": False, "message": friendly}, 400)


class AdminBulkStudentsHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        rows = body.get("students") or []
        if not isinstance(rows, list) or not rows:
            self.write_json({"success": False, "message": "No student rows provided."}, 400)
            return

        added = 0
        failed = []
        for idx, row in enumerate(rows, start=1):
            roll_number = str(row.get("roll_number") or "").strip()
            name = str(row.get("name") or "").strip()
            email = str(row.get("email") or "").strip()
            phone = str(row.get("phone") or "").strip()
            password = str(row.get("password") or "student123")
            course = str(row.get("course") or "").strip()
            year = str(row.get("year") or "").strip()
            division = str(row.get("division") or "").strip()
            if not all([roll_number, name, email, course, year, division]):
                failed.append({"row": idx, "roll_number": roll_number, "error": "Missing required fields"})
                continue
            ok, msg = db.add_student(
                roll_number=roll_number,
                name=name,
                email=email,
                course=course,
                year=year,
                division=division,
                phone=phone or "0000000000",
                password_hash=auth.hash_password(password),
                face_encoding=None,
            )
            if ok:
                added += 1
            else:
                failed.append({"row": idx, "roll_number": roll_number, "error": msg})
        self.write_json({
            "success": True,
            "added": added,
            "failed_count": len(failed),
            "failed": failed,
            "message": f"Imported {added} student(s), {len(failed)} skipped/failed.",
        })


class AdminDeleteStudentHandler(BaseAPIHandler):
    def put(self, student_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        name = (body.get("name") or "").strip()
        email = (body.get("email") or "").strip()
        phone = (body.get("phone") or "").strip()
        course = (body.get("course") or "").strip()
        year = (body.get("year") or "").strip()
        division = (body.get("division") or "").strip()
        new_pw = body.get("new_password") or ""
        if not all([name, email, course, year, division]):
            self.write_json({"success": False, "message": "Name, email, course, year, and division are required."}, 400)
            return
        try:
            with sqlite3.connect(db.DB_PATH) as conn:
                if new_pw:
                    if len(new_pw) < 6:
                        self.write_json({"success": False, "message": "New password must be at least 6 characters."}, 400)
                        return
                    conn.execute(
                        "UPDATE students SET name=?, email=?, phone=?, course=?, year=?, division=?, password_hash=? WHERE id=?",
                        (name, email, phone, course, year, division, auth.hash_password(new_pw), int(student_id)),
                    )
                else:
                    conn.execute(
                        "UPDATE students SET name=?, email=?, phone=?, course=?, year=?, division=? WHERE id=?",
                        (name, email, phone, course, year, division, int(student_id)),
                    )
                conn.commit()
            log_admin_audit("EDIT_STUDENT", f"id={student_id}", f"{name} ({course} {year} {division})" + (" +pw_reset" if new_pw else ""))
            self.write_json({"success": True, "message": "Student updated successfully!"})
        except sqlite3.IntegrityError:
            self.write_json({"success": False, "message": f"Email '{email}' is already used by another student."}, 400)

    def delete(self, student_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        db.delete_student(int(student_id))
        log_admin_audit("DELETE_STUDENT", f"id={student_id}")
        self.write_json({"success": True, "message": "Student deleted"})


class AdminTeachersHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        teachers_raw = db.get_all_teachers() or []
        teachers = []
        for t in teachers_raw:
            item = sanitize_teacher(t)
            item["assignments"] = db.get_teacher_assignments(t["id"]) or []
            teachers.append(item)
        self.write_json({"teachers": teachers})

    def post(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        teacher_id = (body.get("teacher_id") or "").strip()
        name = (body.get("name") or "").strip()
        email = (body.get("email") or "").strip()
        phone = (body.get("phone") or "").strip()
        password = body.get("password") or ""

        if not all([teacher_id, name, email, phone, password]):
            self.write_json({"success": False, "message": "Please fill all fields"}, 400)
            return

        password_hash = auth.hash_password(password)
        success, msg = db.add_teacher(
            teacher_id=teacher_id,
            name=name,
            email=email,
            phone=phone,
            password_hash=password_hash,
        )
        if success:
            self.write_json({"success": True, "message": f"Teacher added: {teacher_id}"})
        else:
            self.write_json({"success": False, "message": msg}, 400)


class AdminAssignCourseHandler(BaseAPIHandler):
    def post(self, teacher_db_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        course = body.get("course") or ""
        year = body.get("year") or ""
        division = body.get("division") or ""
        subject = (body.get("subject") or "").strip()

        if not subject:
            self.write_json({"success": False, "message": "Please enter subject name"}, 400)
            return

        success, msg = db.assign_course_to_teacher(
            teacher_db_id=int(teacher_db_id),
            course=course,
            year=year,
            division=division,
            subject=subject,
        )
        if success:
            self.write_json({"success": True, "message": "Course assigned"})
        else:
            self.write_json({"success": False, "message": msg}, 400)


class AdminDeleteAssignmentHandler(BaseAPIHandler):
    def delete(self, assignment_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute("DELETE FROM teacher_assignments WHERE id = ?", (int(assignment_id),))
            conn.commit()
        log_admin_audit("UNASSIGN_COURSE", f"assignment_id={assignment_id}")
        self.write_json({"success": True, "message": "Course assignment removed"})


class AdminDeleteTeacherHandler(BaseAPIHandler):
    def put(self, teacher_db_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        name = (body.get("name") or "").strip()
        email = (body.get("email") or "").strip()
        phone = (body.get("phone") or "").strip()
        new_pw = body.get("new_password") or ""
        if not all([name, email]):
            self.write_json({"success": False, "message": "Name and email are required."}, 400)
            return
        try:
            with sqlite3.connect(db.DB_PATH) as conn:
                if new_pw:
                    if len(new_pw) < 6:
                        self.write_json({"success": False, "message": "New password must be at least 6 characters."}, 400)
                        return
                    conn.execute(
                        "UPDATE teachers SET name=?, email=?, phone=?, password_hash=? WHERE id=?",
                        (name, email, phone, auth.hash_password(new_pw), int(teacher_db_id)),
                    )
                else:
                    conn.execute(
                        "UPDATE teachers SET name=?, email=?, phone=? WHERE id=?",
                        (name, email, phone, int(teacher_db_id)),
                    )
                conn.commit()
            log_admin_audit("EDIT_TEACHER", f"id={teacher_db_id}", name + (" +pw_reset" if new_pw else ""))
            self.write_json({"success": True, "message": "Teacher updated successfully!"})
        except sqlite3.IntegrityError:
            self.write_json({"success": False, "message": f"Email '{email}' is already used by another teacher."}, 400)

    def delete(self, teacher_db_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        db.delete_teacher(int(teacher_db_id))
        log_admin_audit("DELETE_TEACHER", f"id={teacher_db_id}")
        self.write_json({"success": True, "message": "Teacher deleted"})


class AdminForceEndSessionHandler(BaseAPIHandler):
    def post(self, session_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        db.end_session(int(session_id))
        log_admin_audit("FORCE_END_SESSION", f"session_id={session_id}")
        self.write_json({"success": True, "message": "Session force-ended"})


class AdminHolidaysHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin", "teacher", "student"])
        if not sess:
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute("SELECT holiday_date, title FROM holidays ORDER BY holiday_date ASC").fetchall()
        self.write_json({"holidays": [dict(r) for r in rows]})

    def post(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        hdate = (body.get("holiday_date") or "").strip()
        title = (body.get("title") or "").strip()
        if not hdate or not title:
            self.write_json({"success": False, "message": "Date and holiday title are required."}, 400)
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                "INSERT INTO holidays (holiday_date, title) VALUES (?, ?) ON CONFLICT(holiday_date) DO UPDATE SET title = excluded.title",
                (hdate, title),
            )
            conn.commit()
        log_admin_audit("ADD_HOLIDAY", hdate, title)
        self.write_json({"success": True, "message": f"Holiday saved: {hdate} ({title})"})

    def delete(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        hdate = self.get_argument("date", "")
        if not hdate:
            self.write_json({"success": False, "message": "Missing date"}, 400)
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute("DELETE FROM holidays WHERE holiday_date = ?", (hdate,))
            conn.commit()
        log_admin_audit("DELETE_HOLIDAY", hdate)
        self.write_json({"success": True, "message": "Holiday removed"})


class AdminBackupDBHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        if not os.path.exists(db.DB_PATH):
            self.write_json({"error": "Database file not found"}, 404)
            return
        fname = f"attendance_backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}.db"
        self.set_header("Content-Type", "application/octet-stream")
        self.set_header("Content-Disposition", f'attachment; filename="{fname}"')
        with open(db.DB_PATH, "rb") as f:
            self.write(f.read())
        log_admin_audit("BACKUP_DB", fname)
        self.finish()


class AdminAuditLogsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute("SELECT id, action, target, details, created_at FROM admin_audit_logs ORDER BY id DESC LIMIT 100").fetchall()
        self.write_json({"logs": [dict(r) for r in rows]})


class AdminLogsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        teacher_id_str = self.get_argument("teacher_db_id", "")
        teacher_db_id = int(teacher_id_str) if teacher_id_str else None
        course = self.get_argument("course", "") or None
        date_from_str = self.get_argument("date_from", "")
        date_to_str = self.get_argument("date_to", "")

        date_from = date.fromisoformat(date_from_str) if date_from_str else None
        date_to = date.fromisoformat(date_to_str) if date_to_str else None

        logs = db.get_attendance_logs(
            teacher_db_id=teacher_db_id,
            course=course,
            date_from=date_from,
            date_to=date_to,
        ) or []
        formatted = [
            {
                "roll_number": log.get("roll_number", ""),
                "name": log.get("name", ""),
                "subject": log.get("subject", ""),
                "course": log.get("course", ""),
                "mark_time": utils.format_datetime(log.get("mark_time")),
                "verification_status": log.get("verification_status", ""),
            }
            for log in logs
        ]
        self.write_json({"logs": formatted})


class AdminAnalyticsHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        students = [sanitize_student(s) for s in (db.get_all_students() or [])]
        teacher_stats = db.get_teacher_session_stats() or []
        daily_trend = db.get_daily_attendance_trend(days=30) or []

        student_rates = []
        if db.is_supabase():
            try:
                from collections import defaultdict
                ses_res = db._supabase.table("sessions").select("id,course,year,division").execute()
                att_res = db._supabase.table("attendance").select("session_id,student_id").execute()
                all_sessions = ses_res.data or []
                all_att = att_res.data or []
                att_by_student = defaultdict(set)
                for a in all_att:
                    att_by_student[a["student_id"]].add(a["session_id"])
                for s in students:
                    matching = [se["id"] for se in all_sessions if se["course"] == s["course"] and se["year"] == s.get("year","") and se["division"] == s.get("division","")]
                    tot = len(matching)
                    att = len(att_by_student[s["id"]] & set(matching))
                    pct = round((att / tot) * 100, 1) if tot > 0 else 0.0
                    student_rates.append({"roll_number": s["roll_number"], "name": s["name"], "course": s.get("course",""), "year": s.get("year",""), "division": s.get("division",""), "total_sessions": tot, "attended_sessions": att, "percentage": pct, "is_defaulter": tot > 0 and pct < 75.0})
            except Exception:
                student_rates = []
        else:
            try:
                with sqlite3.connect(db.DB_PATH) as conn:
                    conn.row_factory = sqlite3.Row
                    rows = conn.execute(
                        """
                        SELECT st.roll_number, st.name, st.course, st.year, st.division,
                               COUNT(DISTINCT ses.id) AS total_sessions,
                               COUNT(DISTINCT att.id) AS attended_sessions
                        FROM students st
                        LEFT JOIN sessions ses
                          ON st.course = ses.course AND st.year = ses.year AND st.division = ses.division
                        LEFT JOIN attendance att
                          ON att.session_id = ses.id AND att.student_id = st.id
                        WHERE st.is_active = 1
                        GROUP BY st.id
                        ORDER BY st.roll_number ASC
                        """
                    ).fetchall()
                for r in rows:
                    tot = r["total_sessions"] or 0
                    att = r["attended_sessions"] or 0
                    pct = round((att / tot) * 100, 1) if tot > 0 else 0.0
                    student_rates.append({"roll_number": r["roll_number"], "name": r["name"], "course": r["course"], "year": r["year"], "division": r["division"], "total_sessions": tot, "attended_sessions": att, "percentage": pct, "is_defaulter": tot > 0 and pct < 75.0})
            except Exception:
                student_rates = []
        self.write_json({
            "students": students,
            "teacher_stats": teacher_stats,
            "daily_trend": daily_trend,
            "student_rates": student_rates,
        })


# ── Timetable Helpers & Handlers ───────────────────────────────

DAY_ALIASES = {
    "mon": "Monday", "monday": "Monday",
    "tue": "Tuesday", "tues": "Tuesday", "tuesday": "Tuesday",
    "wed": "Wednesday", "wednesday": "Wednesday",
    "thu": "Thursday", "thur": "Thursday", "thurs": "Thursday", "thursday": "Thursday",
    "fri": "Friday", "friday": "Friday",
    "sat": "Saturday", "saturday": "Saturday",
    "sun": "Sunday", "sunday": "Sunday",
}


def normalize_day(raw: str) -> str | None:
    if not raw:
        return None
    key = raw.strip().lower().rstrip(".")
    return DAY_ALIASES.get(key)


def clean_cell(val) -> str:
    if not val:
        return ""
    return " ".join(str(val).split()).strip()


def match_teacher_db_id(faculty_name: str, teachers: list[dict]) -> int | None:
    if not faculty_name:
        return None
    fn = faculty_name.lower()
    for t in teachers:
        tname = (t.get("name") or "").lower().strip()
        if not tname:
            continue
        if tname in fn or fn in tname:
            return int(t["id"])
        # Token match (e.g., last name + first name)
        t_parts = [p for p in tname.replace(".", " ").split() if len(p) > 2]
        if t_parts and all(p in fn for p in t_parts):
            return int(t["id"])
    return None


def match_faculty_for_subject(subject: str, faculty_map: dict[str, str]) -> str:
    if not subject or not faculty_map:
        return ""
    sl = subject.lower().strip()
    if sl in faculty_map:
        return faculty_map[sl]
    # Substring or token overlap (e.g. "Gen AI" <-> "Generative AI -I")
    s_tokens = [w for w in sl.replace("-", " ").split() if len(w) > 1]
    best_fac = ""
    best_score = 0
    for course_title, fac in faculty_map.items():
        cl = course_title.lower()
        if sl in cl or cl in sl:
            return fac
        score = sum(1 for tok in s_tokens if tok in cl or any(cw.startswith(tok[:3]) for cw in cl.split() if len(tok) >= 3))
        if score > best_score:
            best_score = score
            best_fac = fac
    return best_fac if best_score > 0 else ""


def parse_timetable_pdf(pdf_bytes: bytes, course: str, year: str, division: str) -> list[dict]:
    import pdfplumber
    teachers = db.get_all_teachers() or []
    tables = []
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for page in pdf.pages:
            for tbl in (page.extract_tables() or []):
                if tbl:
                    tables.append(tbl)

    faculty_map: dict[str, str] = {}
    grid_tables = []

    for tbl in tables:
        if not tbl or not tbl[0]:
            continue
        hdr = [clean_cell(c).lower() for c in tbl[0]]
        if any("faculty" in h or "teacher" in h for h in hdr):
            for row in tbl[1:]:
                if len(row) >= 2:
                    ct = clean_cell(row[0])
                    fc = clean_cell(row[1])
                    if ct and fc:
                        faculty_map[ct.lower()] = fc
        elif any(normalize_day(c) for c in hdr):
            grid_tables.append(tbl)

    entries = []
    for tbl in grid_tables:
        hdr = tbl[0]
        day_cols: dict[int, str] = {}
        time_col = 0
        for idx, cell in enumerate(hdr):
            txt = clean_cell(cell)
            if "time" in txt.lower():
                time_col = idx
            d = normalize_day(txt)
            if d:
                day_cols[idx] = d

        for row in tbl[1:]:
            if not row or len(row) <= time_col:
                continue
            raw_time = str(row[time_col] or "").strip()
            time_lines = [clean_cell(t) for t in raw_time.splitlines() if clean_cell(t)]
            time_slot = " / ".join(time_lines) if time_lines else ""
            if not time_slot:
                continue

            for col_idx, day_name in day_cols.items():
                if col_idx >= len(row):
                    continue
                subj = clean_cell(row[col_idx])
                if not subj:
                    continue
                fac = match_faculty_for_subject(subj, faculty_map)
                tid = match_teacher_db_id(fac, teachers)
                entries.append({
                    "course": course,
                    "year": year,
                    "division": division,
                    "day_of_week": day_name,
                    "time_slot": time_slot,
                    "subject": subj,
                    "faculty_name": fac,
                    "teacher_db_id": tid,
                    "room": "",
                })
    return entries


def fetch_timetable_rows(where_clause: str = "", params: tuple = ()) -> list[dict]:
    teachers = {t["id"]: t for t in (db.get_all_teachers() or [])}
    with sqlite3.connect(db.DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        sql = f"SELECT * FROM timetable_entries {where_clause} ORDER BY id ASC"
        rows = conn.execute(sql, params).fetchall()
    result = []
    for r in rows:
        item = dict(r)
        t = teachers.get(item.get("teacher_db_id"))
        item["teacher_name"] = t["name"] if t else (item.get("faculty_name") or "")
        item["teacher_code"] = t["teacher_id"] if t else ""
        result.append(item)
    return result


class AdminTimetableHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        course = self.get_argument("course", "")
        year = self.get_argument("year", "")
        division = self.get_argument("division", "")
        clauses, params = [], []
        if course:
            clauses.append("course = ?")
            params.append(course)
        if year:
            clauses.append("year = ?")
            params.append(year)
        if division:
            clauses.append("division = ?")
            params.append(division)
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        entries = fetch_timetable_rows(where, tuple(params))
        self.write_json({"entries": entries})

    def post(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        course = (body.get("course") or "").strip()
        year = (body.get("year") or "").strip()
        division = (body.get("division") or "").strip()
        day = normalize_day(body.get("day_of_week") or "") or (body.get("day_of_week") or "").strip()
        time_slot = (body.get("time_slot") or "").strip()
        subject = (body.get("subject") or "").strip()
        faculty_name = (body.get("faculty_name") or "").strip()
        teacher_db_id = body.get("teacher_db_id")
        room = (body.get("room") or "").strip()
        lecture_type = (body.get("lecture_type") or "Lecture").strip() or "Lecture"

        if not all([course, year, division, day, time_slot, subject]):
            self.write_json({"success": False, "message": "Course, year, division, day, time slot, and subject are required."}, 400)
            return
        tid = int(teacher_db_id) if teacher_db_id not in (None, "", "null") else None
        if tid and not faculty_name:
            t = next((x for x in (db.get_all_teachers() or []) if x["id"] == tid), None)
            if t:
                faculty_name = t["name"]
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                """
                INSERT INTO timetable_entries (course, year, division, day_of_week, time_slot, subject, faculty_name, teacher_db_id, room, lecture_type)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (course, year, division, day, time_slot, subject, faculty_name, tid, room, lecture_type),
            )
            conn.commit()
        self.write_json({"success": True, "message": "Timetable slot added!"})


class AdminTimetableItemHandler(BaseAPIHandler):
    def put(self, entry_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        day = normalize_day(body.get("day_of_week") or "") or (body.get("day_of_week") or "").strip()
        time_slot = (body.get("time_slot") or "").strip()
        subject = (body.get("subject") or "").strip()
        faculty_name = (body.get("faculty_name") or "").strip()
        teacher_db_id = body.get("teacher_db_id")
        room = (body.get("room") or "").strip()
        lecture_type = (body.get("lecture_type") or "Lecture").strip() or "Lecture"
        tid = int(teacher_db_id) if teacher_db_id not in (None, "", "null") else None
        if tid:
            t = next((x for x in (db.get_all_teachers() or []) if x["id"] == tid), None)
            if t and not faculty_name:
                faculty_name = t["name"]
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute(
                """
                UPDATE timetable_entries
                SET day_of_week = COALESCE(NULLIF(?, ''), day_of_week),
                    time_slot = COALESCE(NULLIF(?, ''), time_slot),
                    subject = COALESCE(NULLIF(?, ''), subject),
                    faculty_name = ?,
                    teacher_db_id = ?,
                    room = ?,
                    lecture_type = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (day, time_slot, subject, faculty_name, tid, room, lecture_type, int(entry_id)),
            )
            conn.commit()
        self.write_json({"success": True, "message": "Timetable slot updated!"})

    def delete(self, entry_id):
        sess = self.require_role(["admin"])
        if not sess:
            return
        with sqlite3.connect(db.DB_PATH) as conn:
            conn.execute("DELETE FROM timetable_entries WHERE id = ?", (int(entry_id),))
            conn.commit()
        self.write_json({"success": True, "message": "Timetable slot deleted"})


class AdminTimetableUploadCSVHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        rows = body.get("entries") or []
        course_def = (body.get("course") or "").strip()
        year_def = (body.get("year") or "").strip()
        div_def = (body.get("division") or "").strip()
        replace = bool(body.get("replace_existing", False))
        if not rows:
            self.write_json({"success": False, "message": "No timetable rows provided."}, 400)
            return

        teachers = db.get_all_teachers() or []
        inserted = 0
        with sqlite3.connect(db.DB_PATH) as conn:
            if replace and course_def and year_def and div_def:
                conn.execute(
                    "DELETE FROM timetable_entries WHERE course = ? AND year = ? AND division = ?",
                    (course_def, year_def, div_def),
                )
            for row in rows:
                c = (row.get("course") or course_def).strip()
                y = (row.get("year") or year_def).strip()
                dv = (row.get("division") or div_def).strip()
                day = normalize_day(row.get("day_of_week") or row.get("day") or "") or (row.get("day_of_week") or row.get("day") or "").strip()
                ts = (row.get("time_slot") or row.get("time") or "").strip()
                subj = (row.get("subject") or "").strip()
                fac = (row.get("faculty_name") or row.get("faculty") or "").strip()
                room = (row.get("room") or "").strip()
                ltype = (row.get("lecture_type") or row.get("type") or "Lecture").strip() or "Lecture"
                if not all([c, y, dv, day, ts, subj]):
                    continue
                tid = match_teacher_db_id(fac, teachers)
                conn.execute(
                    "INSERT INTO timetable_entries (course, year, division, day_of_week, time_slot, subject, faculty_name, teacher_db_id, room, lecture_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (c, y, dv, day, ts, subj, fac, tid, room, ltype),
                )
                inserted += 1
            conn.commit()
        self.write_json({"success": True, "inserted": inserted, "message": f"Imported {inserted} timetable slot(s) from CSV!"})


class AdminTimetableUploadPDFHandler(BaseAPIHandler):
    def post(self):
        sess = self.require_role(["admin"])
        if not sess:
            return
        body = self.read_json()
        pdf_b64 = body.get("pdf_base64") or ""
        course = (body.get("course") or "").strip()
        year = (body.get("year") or "").strip()
        division = (body.get("division") or "").strip()
        replace = bool(body.get("replace_existing", False))
        if not pdf_b64 or not all([course, year, division]):
            self.write_json({"success": False, "message": "PDF file and class (course, year, division) are required."}, 400)
            return

        if "," in pdf_b64:
            _, pdf_b64 = pdf_b64.split(",", 1)
        try:
            pdf_bytes = base64.b64decode(pdf_b64)
            entries = parse_timetable_pdf(pdf_bytes, course, year, division)
        except Exception as e:
            self.write_json({"success": False, "message": f"Failed to parse PDF: {str(e)}"}, 400)
            return

        if not entries:
            self.write_json({"success": False, "message": "No timetable table found in this PDF. Try CSV upload or add slots manually."}, 400)
            return

        with sqlite3.connect(db.DB_PATH) as conn:
            if replace:
                conn.execute(
                    "DELETE FROM timetable_entries WHERE course = ? AND year = ? AND division = ?",
                    (course, year, division),
                )
            for e in entries:
                conn.execute(
                    "INSERT INTO timetable_entries (course, year, division, day_of_week, time_slot, subject, faculty_name, teacher_db_id, room) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (e["course"], e["year"], e["division"], e["day_of_week"], e["time_slot"], e["subject"], e["faculty_name"], e["teacher_db_id"], e["room"]),
                )
            conn.commit()
        self.write_json({"success": True, "inserted": len(entries), "message": f"Extracted and saved {len(entries)} timetable slot(s) from PDF!"})


class TeacherTimetableHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["teacher"])
        if not sess:
            return
        teacher_db_id = int(sess["user"]["teacher_db_id"])
        teacher_name = (sess["user"]["name"] or "").strip().lower()
        name_tokens = [p for p in teacher_name.replace(".", " ").split() if len(p) > 2]
        assignments = db.get_teacher_assignments(teacher_db_id) or []
        assign_keys = {
            (a["course"], a["year"], a["division"], a["subject"].strip().lower())
            for a in assignments
        }

        all_rows = fetch_timetable_rows()
        annotated = []
        for r in all_rows:
            fac_low = (r.get("faculty_name") or "").lower()
            by_id = r.get("teacher_db_id") == teacher_db_id
            by_name = bool(teacher_name and (teacher_name in fac_low or (name_tokens and all(p in fac_low for p in name_tokens))))
            by_assign = (r["course"], r["year"], r["division"], (r.get("subject") or "").strip().lower()) in assign_keys
            r["is_mine"] = bool(by_id or by_name or by_assign)
            annotated.append(r)

        with sqlite3.connect(db.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            hol_rows = conn.execute("SELECT holiday_date, title FROM holidays").fetchall()
        self.write_json({
            "entries": annotated,
            "assignments": assignments,
            "holidays": [dict(h) for h in hol_rows],
        })


class StudentTimetableHandler(BaseAPIHandler):
    def get(self):
        sess = self.require_role(["student"])
        if not sess:
            return
        student = db.get_student_by_roll(sess["user"]["id"])
        if not student:
            self.write_json({"error": "Student not found"}, 404)
            return
        entries = fetch_timetable_rows(
            "WHERE course = ? AND year = ? AND division = ?",
            (student["course"], student["year"], student["division"]),
        )
        if db.is_supabase():
            try:
                ses_res = db._supabase.table("sessions").select("subject,start_time").eq("course", student["course"]).eq("year", student["year"]).eq("division", student["division"]).execute()
                conducted = [{"subject": r["subject"], "date": str(r["start_time"] or "")[:10]} for r in (ses_res.data or []) if r.get("start_time")]
                hol_res = db._supabase.table("holidays").select("holiday_date,title").execute()
                holidays = hol_res.data or []
            except Exception:
                conducted = []
                holidays = []
        else:
            try:
                with sqlite3.connect(db.DB_PATH) as conn:
                    conn.row_factory = sqlite3.Row
                    ses_rows = conn.execute(
                        "SELECT subject, DATE(start_time) AS ses_date FROM sessions WHERE course = ? AND year = ? AND division = ?",
                        (student["course"], student["year"], student["division"]),
                    ).fetchall()
                    hol_rows = conn.execute("SELECT holiday_date, title FROM holidays").fetchall()
                conducted = [{"subject": r["subject"], "date": r["ses_date"]} for r in ses_rows if r["ses_date"]]
                holidays = [dict(h) for h in hol_rows]
            except Exception:
                conducted = []
                holidays = []
        self.write_json({
            "entries": entries,
            "conducted_sessions": conducted,
            "holidays": holidays,
            "class_info": {"course": student["course"], "year": student["year"], "division": student["division"]},
        })


class NoCacheStaticFileHandler(tornado.web.StaticFileHandler):
    def set_extra_headers(self, path):
        self.set_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")


class IndexHandler(tornado.web.RequestHandler):
    def get(self):
        self.set_header("Content-Type", "text/html; charset=utf-8")
        self.set_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        # Allow camera and geolocation on mobile browsers
        self.set_header("Permissions-Policy", "camera=*, geolocation=*, microphone=()")
        self.set_header("Feature-Policy", "camera *; geolocation *")
        with open(os.path.join(FRONTEND_DIR, "index.html"), "r", encoding="utf-8") as f:
            self.write(f.read())


def make_app():
    return tornado.web.Application([
        (r"/", IndexHandler),
        (r"/api/auth/me", AuthMeHandler),
        (r"/api/auth/login", AuthLoginHandler),
        (r"/api/auth/logout", AuthLogoutHandler),
        (r"/api/auth/change-password", AuthChangePasswordHandler),

        (r"/api/student/profile", StudentProfileHandler),
        (r"/api/student/register-face", StudentRegisterFaceHandler),
        (r"/api/student/active-sessions", StudentActiveSessionsHandler),
        (r"/api/student/verify-pin", StudentVerifyPinHandler),
        (r"/api/student/check-radar", StudentCheckRadarHandler),
        (r"/api/student/mark-attendance", StudentMarkAttendanceHandler),
        (r"/api/student/attendance", StudentAttendanceHandler),
        (r"/api/student/leave-requests", StudentLeaveRequestsHandler),
        (r"/api/student/timetable", StudentTimetableHandler),

        (r"/api/teacher/assignments", TeacherAssignmentsHandler),
        (r"/api/teacher/leave-requests", TeacherLeaveRequestsHandler),
        (r"/api/teacher/timetable", TeacherTimetableHandler),
        (r"/api/teacher/radar-presets", TeacherRadarPresetsHandler),
        (r"/api/teacher/defaulters", TeacherDefaultersHandler),
        (r"/api/teacher/sessions", TeacherSessionsHandler),
        (r"/api/teacher/sessions/([0-9]+)/end", TeacherEndSessionHandler),
        (r"/api/teacher/sessions/([0-9]+)/extend", TeacherExtendSessionHandler),
        (r"/api/teacher/sessions/([0-9]+)/manual-mark", TeacherManualMarkHandler),
        (r"/api/teacher/sessions/([0-9]+)/radar", TeacherSessionRadarHandler),
        (r"/api/teacher/sessions/([0-9]+)/live", TeacherSessionLiveHandler),
        (r"/api/teacher/sessions/([0-9]+)/attendance", TeacherSessionAttendanceHandler),

        (r"/api/admin/overview", AdminOverviewHandler),
        (r"/api/admin/options", AdminOptionsHandler),
        (r"/api/admin/students", AdminStudentsHandler),
        (r"/api/admin/students/bulk", AdminBulkStudentsHandler),
        (r"/api/admin/students/([0-9]+)", AdminDeleteStudentHandler),
        (r"/api/admin/teachers", AdminTeachersHandler),
        (r"/api/admin/teachers/([0-9]+)/assign", AdminAssignCourseHandler),
        (r"/api/admin/teachers/assignments/([0-9]+)", AdminDeleteAssignmentHandler),
        (r"/api/admin/teachers/([0-9]+)", AdminDeleteTeacherHandler),
        (r"/api/admin/sessions/([0-9]+)/end", AdminForceEndSessionHandler),
        (r"/api/admin/holidays", AdminHolidaysHandler),
        (r"/api/admin/backup-db", AdminBackupDBHandler),
        (r"/api/admin/audit-logs", AdminAuditLogsHandler),
        (r"/api/admin/logs", AdminLogsHandler),
        (r"/api/admin/analytics", AdminAnalyticsHandler),
        (r"/api/admin/timetable", AdminTimetableHandler),
        (r"/api/admin/timetable/([0-9]+)", AdminTimetableItemHandler),
        (r"/api/admin/timetable/upload-csv", AdminTimetableUploadCSVHandler),
        (r"/api/admin/timetable/upload-pdf", AdminTimetableUploadPDFHandler),

        (r"/static/(.*)", NoCacheStaticFileHandler, {"path": FRONTEND_DIR}),
    ])


if __name__ == "__main__":
    db.init_db()
    init_radar_table()
    load_persisted_sessions()
    db.expire_old_sessions()

    port = int(os.environ.get("PORT", "8502"))

    # On Railway, the app is served over HTTPS via their proxy.
    # RAILWAY_PUBLIC_DOMAIN is set automatically by Railway.
    # For local dev with SSL certs, SSL_CERT / SSL_KEY env vars are used.
    railway_domain = os.environ.get("RAILWAY_PUBLIC_DOMAIN", "")
    ssl_cert = os.environ.get("SSL_CERT", "")
    ssl_key  = os.environ.get("SSL_KEY", "")

    # Mark as HTTPS if running on Railway (reverse proxy handles TLS)
    # or if local SSL certs are provided.
    IS_HTTPS = bool(railway_domain) or bool(
        ssl_cert and ssl_key and os.path.exists(ssl_cert) and os.path.exists(ssl_key)
    )

    import builtins
    builtins._ATTENDANCE_HTTPS = IS_HTTPS

    app = make_app()

    if ssl_cert and ssl_key and os.path.exists(ssl_cert) and os.path.exists(ssl_key):
        # Local HTTPS with self-signed cert
        app.listen(port, address="0.0.0.0", ssl_options={"certfile": ssl_cert, "keyfile": ssl_key})
        print(f"Attendance System running at https://localhost:{port}")
    else:
        # Railway / plain HTTP (Railway's proxy handles HTTPS termination)
        app.listen(port, address="0.0.0.0")
        if railway_domain:
            print(f"Attendance System running at https://{railway_domain}")
        else:
            print(f"Attendance System running at http://localhost:{port}")

    tornado.ioloop.IOLoop.current().start()

