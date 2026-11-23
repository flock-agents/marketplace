import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { importBooking } from "./bookings";

export function mountRoutes(hono: Hono<any>, kit: Kit) {
  hono.post("/api/bookings/import", async (c) => {
    const input = await c.req.json().catch(() => null);
    const by = c.req.header("x-flock-agent") ?? c.req.header("x-flock-user") ?? "app";
    const res = importBooking(kit, input, by);
    return c.json(res, res.ok ? 200 : 400);
  });
}
