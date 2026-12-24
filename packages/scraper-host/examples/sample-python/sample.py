"""A compatible scraper in the standard library only. It contacts nothing: every value is invented."""

import json
import sys

# A 1x1 PNG standing in for a portal's security code picture.
IMAGE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="


def send(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def receive(wanted):
    """The next message of a wanted type. Exits on "cancel" or when the host goes away."""
    for line in sys.stdin:
        message = json.loads(line)
        if message["type"] == "cancel":
            sys.exit(0)
        if message["type"] == wanted:
            return message
    sys.exit(0)


def academics():
    return {
        "courses": [
            {
                "course_code": "XX101",
                "sem_id": 1,
                "attendance": {
                    "percentage": 100,
                    "total_present": 1,
                    "total_absent": 0,
                    "still_to_go": None,
                    "records": [{"date": "2000-01-03", "time_slot": None, "status": "Present"}],
                },
                "cie": [{"component": "IA1", "marks_obtained": "18", "marks_max": "20"}],
            }
        ]
    }


def academic_history():
    return {
        "cumulative": {"credits_earned": 4, "credits_remaining": 156, "cgpa": 9},
        "backlogs": [],
        "backlog_credits": 0,
        "semesters": [
            {
                "term": "ODD Jan 2000",
                "parity": "odd",
                "supplementary": False,
                "year": 2000,
                "month": 1,
                "credits_registered": 4,
                "credits_earned": 4,
                "sgpa": 9,
                "cgpa": None,
                "courses": [],
            }
        ],
        "portal_updated_on": None,
    }


def main():
    start = receive("start")
    # start["credentials"] would be used to sign in. Never print or log them.
    send({"type": "stage", "stage": "login"})
    send({"type": "code_request", "request_id": "1", "image": IMAGE, "mime": "image/png", "attempt": 1, "max_attempts": 3})
    receive("code")

    readers = {"academics": academics, "academic_history": academic_history}
    result = {"schema_version": 1, "errors": []}
    for done, stage in enumerate(start["stages"], 1):
        send({"type": "stage", "stage": stage})
        result[stage] = readers[stage]()
        send({"type": "progress", "stage": stage, "done": done, "total": len(start["stages"])})
    send({"type": "result", "result": result})


if __name__ == "__main__":
    main()
