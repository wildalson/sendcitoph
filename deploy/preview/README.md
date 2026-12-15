# Private preview

The preview serves a single origin over an SSH tunnel. The browser and server use HTTP on their respective loopback interfaces. SSH encrypts the network hop. Keep both listeners on loopback. Anyone with local access to either machine can reach the login page.

1. Follow the [installation guide](../README.md) with a new database, a dedicated service account and fresh secrets. Keep sandbox mode on, public registration and A2P off, and supplier credentials empty. Set the API port to `18481`, host to `127.0.0.1` and `ALLOWED_ORIGINS=https://preview.invalid`. The reserved origin leaves browser cross-origin access unavailable. The preview needs only same-origin requests.
2. Place the compiled API and its runtime dependencies in `/opt/sendcitoph/current/api` and the frontend build in `/opt/sendcitoph/current/public`. Set the API unit working directory to the API directory and use the installed Node.js path. Keep the environment file accessible only to root.
3. Use a separate unprivileged `sendcitoph-web` account with read access to the static frontend. Install [the preview configuration](nginx.conf) as `/etc/sendcitoph/preview.conf` and [its own unit](sendcitoph-web.service) in `/etc/systemd/system`. This unit runs independently of any public Nginx service. Start both SendcitoPH services with systemd and confirm both ports bind only to loopback.
4. From a trusted computer with SSH access, use the following tunnel. Replace the target with your own verified host.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18480:127.0.0.1:18480 user@host
```

Open [SendcitoPH](http://127.0.0.1:18480/) while the tunnel is running. Check [readiness](http://127.0.0.1:18480/api/health/ready) to verify the API and database. Stop the foreground tunnel with Ctrl+C. The server continues running.

Use the [public HTTPS instructions](../README.md#configure-the-vultr-host) for a live rollout. Keep preview data and keys separate from production.
