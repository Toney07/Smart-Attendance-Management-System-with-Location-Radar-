FROM python:3.11-slim

# System dependencies for MediaPipe and OpenCV
# cache-bust: v2
RUN apt-get update && apt-get install -y \
    libgl1 \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libxrender-dev \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy requirements first for layer caching
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# Copy rest of the app
COPY . .

# Railway injects PORT at runtime — do not hardcode it
ENV PORT=8080

EXPOSE 8080

CMD ["python", "server.py"]
