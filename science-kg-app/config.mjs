import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const workspaceDir = path.dirname(appDir);

export const config = {
  workspaceDir,
  publicDir: path.join(workspaceDir, "public"),
  basePath: (process.env.BASE_PATH || "").replace(/\/+$/, ""),
  mysql: {
    bin: process.env.MYSQL_BIN || "/opt/homebrew/bin/mysql",
    host: process.env.SCIENCE_KG_MYSQL_HOST || "",
    port: process.env.SCIENCE_KG_MYSQL_PORT || "3307",
    socket: process.env.SCIENCE_KG_MYSQL_SOCKET ?? path.join(workspaceDir, "mysql-run", "mysql.sock"),
    user: process.env.SCIENCE_KG_MYSQL_USER || "root",
    password: process.env.SCIENCE_KG_MYSQL_PASSWORD || "",
    database: process.env.SCIENCE_KG_MYSQL_DATABASE || "science_kg"
  }
};
