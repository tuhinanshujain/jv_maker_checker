#!/bin/zsh
# Starts the JV Maker-Checker tool at http://localhost:8000
cd "$(dirname "$0")"
if [ ! -d frontend/dist ]; then (cd frontend && npm install && npm run build); fi
cd backend && exec .venv/bin/uvicorn main:app --port 8000
