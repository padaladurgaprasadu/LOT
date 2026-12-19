# LOT AI Omnichannel Messaging Bridge (`openclaw/openclaw`)

Run `openclaw` strictly as a **stateless messaging front-door** (WhatsApp, Telegram, Discord, Signal) pointing at LOT AI's Rust Core (`http://rust-core:8080/v1`) so LOT AI remains the single brain, memory layer, and security boundary.

## Launch (Optional Profile)
1. Set `INTERNAL_SERVICE_TOKEN` in `.env`.
2. Start the bridge alongside your core stack:
   `docker compose --profile omnichannel up -d`
3. Pair WhatsApp / Telegram in the OpenClaw CLI logs and message LOT AI directly from your phone.
