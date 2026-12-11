FROM python:3.11.11-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py ./scripts/
ENTRYPOINT ["python", "scripts/import_network.py"]
