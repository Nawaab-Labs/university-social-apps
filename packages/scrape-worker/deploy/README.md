# Deploying the scrape worker

For the owner. It covers the Kubernetes cluster and the Cloud Run job
(`scrape-worker.md` SW-04 to SW-07).

> **Production is offline. Apply nothing and change nothing until you reopen
> it.** Every command here that touches the cluster or Google Cloud is for you
> to run, after that.

## Before anything

1. The server half of SW-04 and SW-05 is merged and deployed.
2. These feature flags are **on**: `worker_oidc_identity`,
   `pipeline_shared_limits` and `pipeline_lease_renewal`. Without the first the
   cluster's tokens are refused. Without the second there is no shared limit, no
   release and no counts. Without the third a long stage can outlive its slot.
3. A version of the public image is published: push a tag `scrape-worker-vX.Y.Z`
   on a commit on `main`. Once, before the first tag: in the repository's
   settings, make the environment `scrape-worker-release`, allow only tags
   `scrape-worker-v*` to use it, and add a tag ruleset so that only you can make
   or move them.

## 1. Build the private image with Chrome

Google Chrome may not be redistributed, so the image that has it lives only in
your own registry. Check the signature of the public image (the release's
summary prints the command), then, from the repository root:

```bash
docker build --platform linux/amd64 -f packages/scrape-worker/Dockerfile.chrome --build-arg BASE=ghcr.io/nawaab-labs/scrape-worker@sha256:DIGEST -t REGISTRY/scrape-worker-chrome:VERSION .
```

```bash
docker push REGISTRY/scrape-worker-chrome:VERSION
```

```bash
docker image inspect --format '{{index .RepoDigests 0}}' REGISTRY/scrape-worker-chrome:VERSION
```

The last one prints the digest to use. Rebuild about monthly, and when Chrome
has a security release: Chrome inside an image does not update itself.

**Why not let each pod download Chrome?** `CHROME_DOWNLOAD=accept` suits one
computer. With several pods each one downloads about 460 MB at start (or they
race to write a shared volume), pods can end up on different Chrome versions,
nothing starts while Google's download is unreachable, and the digest you
deployed no longer says what runs.

## 2. Tell the server about the cluster

The server never calls the cluster: you give it the public keys. With `kubectl`
pointed at the cluster, and `jq`:

```bash
kubectl get --raw /.well-known/openid-configuration | jq -r .issuer
```

```bash
kubectl get --raw /openid/v1/jwks
```

Build the value of `WORKER_OIDC_IDENTITIES`. `AUDIENCE` is any fixed text that
you also put in the overlay; the server's public origin is a good choice.

```bash
AUDIENCE=https://api.example.com
VALUE=$(jq -nc --arg issuer "$(kubectl get --raw /.well-known/openid-configuration | jq -r .issuer)" --arg audience "$AUDIENCE" --argjson jwks "$(kubectl get --raw /openid/v1/jwks)" '[{id:"k8s-worker",issuer:$issuer,audience:$audience,subject:"system:serviceaccount:scrape-worker:scrape-worker",jwks:$jwks}]')
echo "$VALUE" | jq .
```

It holds public keys only. Set it on the API service:

```bash
gcloud run services update better-university --region asia-south1 --update-env-vars "^##^WORKER_OIDC_IDENTITIES=$VALUE"
```

One wrong entry makes the server ignore the whole list, and its log says why.
The deploy workflow only adds and updates variables, so the value stays.

## 3. Apply

Copy the example and fill in its four values. `overlays/mine/` is ignored by
Git.

```bash
cd packages/scrape-worker/deploy/kubernetes && cp -R overlays/example overlays/mine
```

```bash
kubectl apply -f base/namespace.yaml
```

**Cloudflare Access.** The server's worker routes need the Access pair. Put the
two lines `CF_ACCESS_CLIENT_ID=…` and `CF_ACCESS_CLIENT_SECRET=…` in a file
outside the repository, so that they stay out of your shell history:

```bash
kubectl -n scrape-worker create secret generic scrape-worker-cf-access --from-env-file="$HOME/cf-access.env" && rm "$HOME/cf-access.env"
```

**Registry login**, if your registry needs one (otherwise remove the last patch
from the overlay):

```bash
kubectl -n scrape-worker create secret docker-registry scrape-worker-registry --docker-server=REGISTRY --docker-username=USER --docker-password="$(cat "$HOME/registry-token")"
```

```bash
kubectl apply -k overlays/mine
```

## 4. Check

```bash
kubectl -n scrape-worker rollout status deployment/scrape-worker
```

```bash
kubectl -n scrape-worker logs deployment/scrape-worker --tail=50
```

The log says `Claiming jobs`. `HTTP 401` or `403` means the identity list, the
audience or the Access pair is wrong; `403 IDENTITY_MISMATCH` means two
different workers touched one job. The metrics server is ready only when the
stats route answers:

```bash
kubectl -n scrape-worker get pods
```

```bash
kubectl -n scrape-worker port-forward service/scrape-worker-metrics 9090:9090
```

Then open `http://localhost:9090/stats`.

**Network.** The policies allow DNS to `kube-system` and HTTPS to public
addresses. If your cluster uses NodeLocal DNSCache, or the server resolves to a
private address, add that address to `base/network-policy.yaml`.

## Autoscaling

The default is one worker and needs nothing extra. With
[KEDA](https://keda.sh) installed, uncomment the component in your overlay: it
keeps between one and three workers, following `desired_workers`. Keep
`maxReplicaCount` at or below the server's `PIPELINE_PORTAL_SLOT_LIMIT`. More
workers give resilience and faster pickup; they do not raise the portal's limit.

With more than one worker, two stages of one student can run in different pods
and each ask for a security code: the lock that prevents this works inside one
pod only.

## Scale to zero

Without KEDA:

```bash
kubectl -n scrape-worker scale deployment/scrape-worker --replicas=0
```

With KEDA:

```bash
kubectl -n scrape-worker annotate scaledobject scrape-worker autoscaling.keda.sh/paused-replicas=0 --overwrite
```

Remove that annotation (same command, ending `autoscaling.keda.sh/paused-replicas-`)
to resume. Stopping workers give their unfinished jobs back. With no worker
heartbeat the server sends new work to Cloud Run, as it does today.

## Roll back

```bash
kubectl -n scrape-worker rollout undo deployment/scrape-worker
```

Then put the old digest back in your overlay, or the next apply brings the new
one again. To stop the cluster altogether, scale to zero, and turn
`worker_oidc_identity` off to refuse its tokens.

## When the cluster's signing keys change

This happens when you rotate them or rebuild the cluster. The server accepts
only the keys listed, so:

- **Planned rotation:** first make the API server publish both the old and the
  new public key, repeat step 2 (the list then holds both), then switch signing
  to the new key. After an hour, the longest a token lives, remove the old key
  and repeat step 2.
- **Rebuilt cluster:** repeat step 2. Until then its workers get `401` and claim
  nothing, so no job is harmed.

## Cloud Run

The job keeps its name, start command (`node /app/scraper/run_stage.js`, or
`run_stages.js`), variables, secrets and identity-token mode. Only the image
changes, to your private image with Chrome in Artifact Registry
(`asia-south1-docker.pkg.dev/PROJECT/better-university/scrape-worker-chrome`).
Cloud Run cannot make the root filesystem read-only; the rest of the image's
restrictions apply.

**First change the deploy workflow.** `deploy-backend.yml` in
`better-university` deploys the job with the *backend* image on every push to
`main`, so it would undo this on the next deploy. In its `deploy_job` step,
replace `--image "${IMAGE}:${GITHUB_SHA}"` with the private image's digest (a
repository variable, for example `--image "${SCRAPER_JOB_IMAGE}"`).
`scripts/setup-scraper-job.sh` takes the same image as `IMAGE=…`.

Then, from `packages/scrape-worker/deploy`, note the current image and set the new one:

```bash
./cloud-run/job-image.sh show
```

```bash
./cloud-run/job-image.sh set asia-south1-docker.pkg.dev/PROJECT/better-university/scrape-worker-chrome@sha256:DIGEST
```

Check one execution in the Cloud Run console after the next sign-up or refresh.
**Roll back** with `set` and the previous image, and revert the workflow change.
