const isEmpty = (value) => value === undefined || value === null || value === "";
const toInteger = (value, name, min) => {
    const parsed = typeof value === "number" ? value : /^\d+$/.test(String(value).trim()) ? Number(value) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < min) {
        throw new Error(`redis.yaml: invalid ${name} ${JSON.stringify(value)}`);
    }
    return parsed;
};
/**
 * Builds ioredis connection options from redis.yaml values
 * Empty values (an unset %env(...)%) are left out, so ioredis defaults apply
 * @param {RedisYamlConfig} config - The `redis:` section of redis.yaml
 * @returns {RedisOptions} - Options for `new Redis(options)`
 * @throws {Error} - On an invalid port or db
 * @example
 * buildRedisOptions({ path: "/run/redis/redis.sock", password: "secret" }) // { path, password }
 */
export function buildRedisOptions(config = {}) {
    const options = {};
    if (!isEmpty(config.path)) {
        options.path = String(config.path);
    }
    else {
        if (!isEmpty(config.host))
            options.host = String(config.host);
        if (!isEmpty(config.port))
            options.port = toInteger(config.port, "port", 1);
    }
    const username = !isEmpty(config.username) ? config.username : config.user;
    if (!isEmpty(username))
        options.username = String(username);
    if (!isEmpty(config.password))
        options.password = String(config.password);
    if (!isEmpty(config.db))
        options.db = toInteger(config.db, "db", 0);
    const tls = config.tls;
    if (tls === true || tls === "true") {
        options.tls = {};
    }
    else if (typeof tls === "object" && tls !== null) {
        options.tls = tls;
    }
    return options;
}
//# sourceMappingURL=redisOptions.js.map