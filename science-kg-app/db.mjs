import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "./config.mjs";

const execFileAsync = promisify(execFile);

export function sqlValue(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

export function formatSql(sql, params = []) {
  let index = 0;
  return sql.replaceAll("?", () => {
    if (index >= params.length) throw new Error("SQL parameter count mismatch");
    return sqlValue(params[index++]);
  });
}

function mysqlArgs(database = config.mysql.database) {
  const args = [
    `--user=${config.mysql.user}`,
    "--batch",
    "--raw",
    "--skip-column-names",
    "--default-character-set=utf8mb4"
  ];

  if (config.mysql.password) args.push(`--password=${config.mysql.password}`);
  if (config.mysql.socket) {
    args.push(`--socket=${config.mysql.socket}`);
  } else {
    args.push(`--host=${config.mysql.host || "127.0.0.1"}`);
    args.push(`--port=${config.mysql.port}`);
  }
  if (database) args.push(database);
  return args;
}

export async function execute(sql, params = [], options = {}) {
  const finalSql = params.length ? formatSql(sql, params) : sql;
  const args = mysqlArgs(options.database);
  args.push("--execute", finalSql);
  const { stdout } = await execFileAsync(config.mysql.bin, args, {
    maxBuffer: 1024 * 1024 * 64
  });
  return stdout;
}

export async function queryJson(sql, params = []) {
  const wrapped = `SELECT COALESCE(JSON_ARRAYAGG(row_json), JSON_ARRAY()) FROM (${sql}) AS rows_for_json`;
  const output = await execute(wrapped, params);
  const text = output.trim() || "[]";
  return JSON.parse(text);
}

export async function oneJson(sql, params = []) {
  const rows = await queryJson(sql, params);
  return rows[0] || null;
}
