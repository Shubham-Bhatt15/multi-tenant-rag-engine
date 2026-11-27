import express from "express";
import { pool } from "./db/pool.js";
import { redis } from "./redis/client.js";

const app = express();

app.get("/health", async (_req, res) => {
  const db = await pool.query("SELECT current_user");
  const pong = await redis.ping();
  res.json({ db_user: db.rows[0].current_user, redis: pong });
});

app.listen(process.env.PORT, () => console.log(`listening on ${process.env.PORT}`));