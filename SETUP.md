# Add Debtlock to your website

Debtlock runs as a small service at its own address, such as `accounts.yourbusiness.com`, and your website links to it. You keep the website you have.

**You need**
- a server that stays on, with [Node.js](https://nodejs.org) 22.13 or newer
- an address with https that points to it
- a Google Gemini key, if you want the assistant

## 1. Get Debtlock

```bash
git clone https://github.com/amdonatusprince/debtlock.git
```

```bash
cd debtlock
```

## 2. Set up your business

```bash
node src/join.js new data/riverside --name "Riverside Café" --trade "café, sells lunches" --site https://accounts.riversidecafe.com
```

This makes the folder `data/riverside`, with your signing key, your settings and a ready-made accounts page. Back it up, because your records are kept there too.

It also prints your **owner's link**. The link opens your accounts, so keep it like a password. If you lose it, or someone else sees it, make a new one and restart Debtlock:

```bash
node src/join.js link data/riverside
```

## 3. Start it

To use the assistant, copy `.env.example` to `.env` and put your key in it. Then start Debtlock:

```bash
node --env-file-if-exists=.env src/run.js data/riverside
```

It answers on port 4100, on this computer only. Point your web server at it so visitors reach it over https. With [Caddy](https://caddyserver.com), this is the whole setup:

```
accounts.riversidecafe.com {
    reverse_proxy 127.0.0.1:4100 {
        header_up X-Real-IP {remote_host}
    }
}
```

Behind a web server like this, also put `VISITOR_HEADER=x-real-ip` in `.env`. Debtlock then counts each visitor separately. Leave it out if visitors reach Debtlock directly.

If your host gives you a port to use, set `PORT`, and set `HOST=0.0.0.0` if it asks for that.

## 4. Open your accounts

Open your owner's link. You stay signed in on that browser. Anyone who visits without the link sees nothing.

## 5. Link to it from your website

```html
<a href="https://accounts.riversidecafe.com/accounts">Accounts</a>
```

A site builder such as Wix, Squarespace or Shopify only needs a button with that address.

To match your brand, change the colours and fonts at the top of `data/riverside/site/style.css`.

## 6. Connect the businesses you trade with

Both of you need Debtlock running. Use their address:

```bash
node src/join.js connect data/riverside https://accounts.yoursupplier.com
```

You'll see two short codes. Call them and check that both of you see the same two, so you know you connected to the right business. They connect to you the same way. Then both restart Debtlock.

## 7. Clear your first debt

1. Add what you owe or are owed. Type it, or attach the invoice.
2. The other business confirms it.
3. Press **Find a way out**.
4. If there's a circle, every owner approves and the same amount comes off every debt.

Three businesses are enough to make a circle. Amounts are in pounds.

## Try it on one computer first

Use `http://localhost` addresses with a different port for each business, such as `--site http://localhost:4201 --port 4201`. Set up three businesses, start each in its own terminal, and connect them to each other.
