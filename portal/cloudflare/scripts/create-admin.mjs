import { randomBytes, randomUUID, pbkdf2Sync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectDirectory = resolve(scriptDirectory, "..");
const wranglerPath = resolve(projectDirectory, "node_modules/wrangler/bin/wrangler.js");
const databaseName = "fastconnect-dev";
const iterations = 100_000;

function escapeSql(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function askHidden(prompt) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    throw new Error("Run this command in an interactive terminal so the password can be hidden.");
  }

  return new Promise((resolvePrompt, rejectPrompt) => {
    let value = "";
    stdout.write(prompt);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();

    const finish = (error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      if (error) rejectPrompt(error);
      else resolvePrompt(value);
    };

    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === "\u0003") {
          finish(new Error("Administrator creation cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          finish();
          return;
        }
        if (character === "\b" || character === "\u007f") {
          value = value.slice(0, -1);
          continue;
        }
        if (character >= " " && character !== "\u007f" && value.length < 256) {
          value += character;
        }
      }
    };

    stdin.on("data", onData);
  });
}

function parseTarget(args) {
  const targets = args.filter((argument) => argument === "--local" || argument === "--remote");
  if (targets.length > 1) throw new Error("Choose either --local or --remote.");
  const unknown = args.filter((argument) => argument !== "--local" && argument !== "--remote");
  if (unknown.length > 0) throw new Error(`Unknown option: ${unknown[0]}`);
  return targets[0] ?? "--local";
}

async function main() {
  const target = parseTarget(process.argv.slice(2));
  const prompts = createInterface({ input: stdin, output: stdout });
  const usernameInput = (await prompts.question("Admin username: ")).trim();
  const fullName = (await prompts.question("Admin name: ")).trim();
  prompts.close();

  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(usernameInput)) {
    throw new Error("Username must be 3–64 characters and use letters, numbers, dots, underscores, or hyphens.");
  }
  if (fullName.length < 1 || fullName.length > 120) {
    throw new Error("Admin name must be 1–120 characters.");
  }

  const password = await askHidden("Admin password (12–256 characters): ");
  const confirmation = await askHidden("Confirm password: ");
  if (password.length < 12 || password.length > 256) {
    throw new Error("Admin password must be 12–256 characters.");
  }
  if (password !== confirmation) throw new Error("Passwords do not match.");

  const salt = randomBytes(16);
  const passwordHash = `pbkdf2-sha256$${iterations}$${salt.toString("base64url")}$${pbkdf2Sync(
    password,
    salt,
    iterations,
    32,
    "sha256",
  ).toString("base64url")}`;
  const adminId = randomUUID();
  const actor = usernameInput.toLowerCase();
  const sql = `INSERT INTO admins (id, username, password_hash, full_name, role)
SELECT ${escapeSql(adminId)}, ${escapeSql(actor)}, ${escapeSql(passwordHash)}, ${escapeSql(fullName)}, 'admin'
WHERE NOT EXISTS (SELECT 1 FROM admins)
RETURNING username;
INSERT INTO audit_logs (id, actor, action, details)
SELECT ${escapeSql(randomUUID())}, ${escapeSql(actor)}, 'admin_account_created', '{"method":"operator-cli"}'
WHERE EXISTS (SELECT 1 FROM admins WHERE id = ${escapeSql(adminId)});`;

  const temporaryDirectory = await mkdtemp(resolve(tmpdir(), "fastconnect-admin-"));
  const sqlPath = resolve(temporaryDirectory, "create-admin.sql");
  try {
    await writeFile(sqlPath, sql, { encoding: "utf8", mode: 0o600 });
    const result = spawnSync(
      process.execPath,
      [wranglerPath, "d1", "execute", databaseName, target, "--file", sqlPath],
      { cwd: projectDirectory, stdio: "inherit", windowsHide: true },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("Wrangler could not create the admin account.");
    stdout.write("Admin creation command completed. Confirm Wrangler returned one inserted username.\n");
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
