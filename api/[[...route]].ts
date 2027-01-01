import { attachDatabasePool } from "@vercel/functions";
import { createApp } from "../server/app.ts";
import { servicesFromEnv } from "../server/config.ts";

const { services, pool } = servicesFromEnv(process.env);
attachDatabasePool(pool);

export default createApp(services);
