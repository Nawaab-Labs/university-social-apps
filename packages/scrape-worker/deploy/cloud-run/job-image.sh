#!/usr/bin/env bash
# Changes the image of the existing Cloud Run job, and nothing else: its
# command, arguments, variables, secrets and limits stay. Run it yourself, after
# reading ../README.md. It changes production.
#
#   job-image.sh show
#   job-image.sh set  <registry>/<image>@sha256:<digest>
#
# Rolling back is `set` with the image that `show` printed before.
set -euo pipefail

JOB=${JOB:-better-university-scraper}
REGION=${REGION:-asia-south1}

current() {
  gcloud run jobs describe "$JOB" --region "$REGION" \
    --format='value(spec.template.spec.template.spec.containers[0].image)'
}

case "${1:-}" in
  show)
    gcloud run jobs describe "$JOB" --region "$REGION" --format=yaml
    echo "Image now: $(current)"
    ;;
  set)
    image=${2:?usage: job-image.sh set IMAGE@sha256:DIGEST}
    [[ "$image" =~ @sha256:[0-9a-f]{64}$ ]] || { echo "Give the image by digest." >&2; exit 2; }
    mode=$(gcloud run jobs describe "$JOB" --region "$REGION" --format=json |
      jq -r '.spec.template.spec.template.spec.containers[0].env[] | select(.name == "WORKER_AUTH_MODE") | .value')
    [ "$mode" = identity-token ] || { echo "The job's WORKER_AUTH_MODE is '$mode', not identity-token. Stopping." >&2; exit 1; }
    previous=$(current)
    echo "Previous image (keep this to roll back): $previous"
    gcloud run jobs update "$JOB" --region "$REGION" --image "$image"
    echo "Image now: $(current)"
    ;;
  *)
    echo "usage: job-image.sh show | set IMAGE@sha256:DIGEST" >&2
    exit 2
    ;;
esac
