import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * Temporary project folder with minimal config/*.yaml, for tests importing modules that read the config on import
 * (rateLimiter reads security.yaml, Database reads database.yaml...). Returns a function restoring the working
 * directory and removing the folder.
 */
const CONFIG: Record<string, string> = {
  "database.yaml": 'database:\n  host: "localhost"\n  port: "3306"\n  user: "test"\n  password: "test"\n  name: "test"\n',
  "parameters.yaml": 'parameters:\n  api_name: "test"\n  api_version: "1.0.0"\n  api_env: "test"\n',
  "router.yaml": 'router:\n  base_path: ""\n',
  "mailer.yaml": 'mailer:\n  host: "localhost"\n  port: "25"\n  user: ""\n  pass: ""\n  sender: "test@example.com"\n',
  "redis.yaml": 'redis:\n  host: "localhost"\n  port: "6379"\n',
  "security.yaml":
    "security:\n  jwt:\n    secret_key: \"test\"\n    token_expiration: 3600\n    secret_key_refresh: \"test-refresh\"\n" +
    "    refresh_token_expiration: 86400\n    algorithm: \"HS256\"\n  rate_limiter:\n    time: 60000\n" +
    "    max_attempts: 5\n    message: 'Too many attempts'\n  access_control: []\n  role_hierarchy:\n    ROLE_ADMIN: ROLE_USER\n    ROLE_SUPER_ADMIN: ROLE_ADMIN\n"
}

/**
 * @param parentDir - Where to create the project (default: the OS temp folder). Inside tests/, the project's .ts
 *   files are compiled with tsconfig.test.json (legacy decorators), as an app's are.
 */
export function enterTmpProject(parentDir: string = os.tmpdir()): () => void {
  const originalCwd = process.cwd()
  // No leading dot: tsconfig.test.json globs (tests/**/*.ts) skip dot folders
  const dir = fs.mkdtempSync(path.join(parentDir, "tmp-project-"))
  fs.mkdirSync(path.join(dir, "config"))
  for (const [file, content] of Object.entries(CONFIG)) fs.writeFileSync(path.join(dir, "config", file), content)
  // LyraJS projects are ES modules: without it, tsx would load the project's .ts files as CommonJS (other module copies)
  fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n')
  process.chdir(dir)
  return () => {
    process.chdir(originalCwd)
    // Retried: on Windows a child process that just exited may still hold the folder for a moment
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
