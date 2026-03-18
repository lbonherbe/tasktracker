#!/bin/bash
set -e

# Install deps (cached in container layer after first run)
pip install --quiet --no-cache-dir -r /app/requirements.txt

# Run the app
exec python -m uvicorn main:app --host 0.0.0.0 --port 8099
