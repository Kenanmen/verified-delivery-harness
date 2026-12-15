import express from "express";

// The sandbox tells us which port to use through $PORT.
// On your Mac we fall back to 3000.
const port = Number(process.env.PORT ?? 3000);

const app = express();

// A simple health check: proves the server is up.
app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.listen(port, () => {
  console.log(`Front door listening on http://localhost:${port}`);
});
