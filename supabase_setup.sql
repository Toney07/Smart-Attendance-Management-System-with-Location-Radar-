-- ============================================================
-- Supabase Setup Script
-- Run this in: Supabase Dashboard → SQL Editor → New Query
-- ============================================================

-- 1. Students
CREATE TABLE IF NOT EXISTS students (
    id BIGSERIAL PRIMARY KEY,
    roll_number TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    course TEXT NOT NULL,
    year TEXT NOT NULL,
    division TEXT NOT NULL,
    phone TEXT,
    password_hash TEXT NOT NULL,
    face_encoding JSONB,
    registration_date TIMESTAMPTZ DEFAULT NOW(),
    is_active BOOLEAN DEFAULT TRUE
);

-- 2. Teachers
CREATE TABLE IF NOT EXISTS teachers (
    id BIGSERIAL PRIMARY KEY,
    teacher_id TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    phone TEXT,
    password_hash TEXT NOT NULL,
    registration_date TIMESTAMPTZ DEFAULT NOW(),
    is_active BOOLEAN DEFAULT TRUE
);

-- 3. Teacher Assignments
CREATE TABLE IF NOT EXISTS teacher_assignments (
    id BIGSERIAL PRIMARY KEY,
    teacher_id BIGINT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    course TEXT NOT NULL,
    year TEXT NOT NULL,
    division TEXT NOT NULL,
    subject TEXT NOT NULL,
    UNIQUE(teacher_id, course, year, division, subject)
);

-- 4. Sessions
CREATE TABLE IF NOT EXISTS sessions (
    id BIGSERIAL PRIMARY KEY,
    teacher_id BIGINT NOT NULL REFERENCES teachers(id),
    course TEXT NOT NULL,
    year TEXT NOT NULL,
    division TEXT NOT NULL,
    subject TEXT NOT NULL,
    session_pin TEXT NOT NULL,
    start_time TIMESTAMPTZ DEFAULT NOW(),
    end_time TIMESTAMPTZ,
    duration_minutes INTEGER NOT NULL,
    status TEXT DEFAULT 'active'
);

-- 5. Attendance
CREATE TABLE IF NOT EXISTS attendance (
    id BIGSERIAL PRIMARY KEY,
    session_id BIGINT NOT NULL REFERENCES sessions(id),
    student_id BIGINT NOT NULL REFERENCES students(id),
    roll_number TEXT NOT NULL,
    mark_time TIMESTAMPTZ DEFAULT NOW(),
    verification_status TEXT DEFAULT 'face_verified',
    UNIQUE(session_id, student_id)
);

-- 6. Session Radar
CREATE TABLE IF NOT EXISTS session_radar (
    session_id BIGINT PRIMARY KEY,
    enabled BOOLEAN DEFAULT FALSE,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    radius_meters DOUBLE PRECISION DEFAULT 100.0,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. Radar Presets
CREATE TABLE IF NOT EXISTS radar_presets (
    id BIGSERIAL PRIMARY KEY,
    teacher_db_id BIGINT NOT NULL,
    name TEXT NOT NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    radius_meters DOUBLE PRECISION DEFAULT 100.0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 8. Student Radar Pings
CREATE TABLE IF NOT EXISTS student_radar_pings (
    session_id BIGINT NOT NULL,
    student_id BIGINT NOT NULL,
    roll_number TEXT NOT NULL,
    name TEXT NOT NULL,
    distance_meters DOUBLE PRECISION,
    allowed BOOLEAN DEFAULT FALSE,
    accuracy DOUBLE PRECISION,
    pinged_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (session_id, student_id)
);

-- 9. Timetable Entries
CREATE TABLE IF NOT EXISTS timetable_entries (
    id BIGSERIAL PRIMARY KEY,
    course TEXT NOT NULL,
    year TEXT NOT NULL,
    division TEXT NOT NULL,
    day_of_week TEXT NOT NULL,
    time_slot TEXT NOT NULL,
    subject TEXT NOT NULL,
    faculty_name TEXT DEFAULT '',
    teacher_db_id BIGINT,
    room TEXT DEFAULT '',
    lecture_type TEXT DEFAULT 'Lecture',
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 10. Leave Requests
CREATE TABLE IF NOT EXISTS leave_requests (
    id BIGSERIAL PRIMARY KEY,
    student_id BIGINT NOT NULL,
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
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 11. Holidays
CREATE TABLE IF NOT EXISTS holidays (
    holiday_date TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 12. Admin Audit Logs
CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    action TEXT NOT NULL,
    target TEXT DEFAULT '',
    details TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 13. Web Sessions
CREATE TABLE IF NOT EXISTS web_sessions (
    token TEXT PRIMARY KEY,
    user_json TEXT NOT NULL,
    liveness_json TEXT DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- Row Level Security — disable for backend use
-- (server.py uses service role key, not anon key)
-- ============================================================
ALTER TABLE students DISABLE ROW LEVEL SECURITY;
ALTER TABLE teachers DISABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_assignments DISABLE ROW LEVEL SECURITY;
ALTER TABLE sessions DISABLE ROW LEVEL SECURITY;
ALTER TABLE attendance DISABLE ROW LEVEL SECURITY;
ALTER TABLE session_radar DISABLE ROW LEVEL SECURITY;
ALTER TABLE radar_presets DISABLE ROW LEVEL SECURITY;
ALTER TABLE student_radar_pings DISABLE ROW LEVEL SECURITY;
ALTER TABLE timetable_entries DISABLE ROW LEVEL SECURITY;
ALTER TABLE leave_requests DISABLE ROW LEVEL SECURITY;
ALTER TABLE holidays DISABLE ROW LEVEL SECURITY;
ALTER TABLE admin_audit_logs DISABLE ROW LEVEL SECURITY;
ALTER TABLE web_sessions DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- Grant full access to service_role (required for backend)
-- ============================================================
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;
