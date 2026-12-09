import json
import os
import time
import redis

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
r = redis.Redis.from_url(REDIS_URL, decode_responses=True)


def process_job(job: dict) -> None:
    print(f"[processing] job_id={job['job_id']} sha256={job['sha256']} path={job['path']}")
    time.sleep(1)
    print(f"[completed] job_id={job['job_id']}")


def run() -> None:
    print("MashupMatcher worker escuchando en cola 'mashup:jobs'...")
    while True:
        item = r.blpop("mashup:jobs", timeout=5)
        if not item:
            continue
        _, raw_payload = item
        job = json.loads(raw_payload)
        try:
            process_job(job)
        except Exception as exc:
            print(f"[error] job_id={job.get('job_id')} error={exc}")


if __name__ == "__main__":
    run()