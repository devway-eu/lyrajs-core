import { BlockList, isIP } from "node:net";
const PRESETS = {
    loopback: ["127.0.0.0/8", "::1/128"],
    linklocal: ["169.254.0.0/16", "fe80::/10"],
    uniquelocal: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"]
};
const invalid = (value, reason) => new Error(`Invalid "trust proxy" setting ${JSON.stringify(value)}: ${reason}. ` +
    `Use false, true, a number of hops, or addresses / CIDRs / "loopback", "linklocal", "uniquelocal".`);
/**
 * Normalizes an address: IPv4-mapped IPv6 to IPv4, brackets and ports removed
 * @returns The address, or null when it isn't an IP address
 */
export function normalizeAddress(value) {
    if (!value)
        return null;
    let address = value.trim();
    const bracketed = address.match(/^\[([^\]]+)\](?::\d+)?$/);
    if (bracketed)
        address = bracketed[1];
    else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(address))
        address = address.slice(0, address.lastIndexOf(":"));
    const mapped = address.match(/^::ffff:(\d{1,3}(\.\d{1,3}){3})$/i);
    if (mapped)
        address = mapped[1];
    return isIP(address) ? address : null;
}
/**
 * Compiles a `trust proxy` setting into a trust function
 * @throws {Error} - On an invalid setting (checked when the setting is set)
 */
export function compileTrust(setting) {
    var _a;
    if (setting === false)
        return () => false;
    if (setting === true)
        return () => true;
    if (typeof setting === "number") {
        if (!Number.isSafeInteger(setting) || setting < 0)
            throw invalid(setting, "a number of hops is a whole number >= 0");
        return (_address, hop) => hop < setting;
    }
    const entries = typeof setting === "string"
        ? setting.split(",").map((s) => s.trim()).filter(Boolean)
        : Array.isArray(setting)
            ? setting
            : null;
    if (!entries || entries.length === 0)
        throw invalid(setting, "expected a boolean, a number, a string or an array");
    const list = new BlockList();
    let trustsLoopback = false;
    for (const entry of entries) {
        if (typeof entry !== "string")
            throw invalid(setting, `${JSON.stringify(entry)} is not a string`);
        const ranges = (_a = PRESETS[entry]) !== null && _a !== void 0 ? _a : [entry];
        if (entry === "loopback")
            trustsLoopback = true;
        for (const range of ranges) {
            const [base, prefix, ...rest] = range.split("/");
            const family = isIP(base);
            if (!family || rest.length > 0)
                throw invalid(setting, `${JSON.stringify(entry)} is not an address or a CIDR`);
            const type = family === 4 ? "ipv4" : "ipv6";
            if (prefix === undefined) {
                list.addAddress(base, type);
            }
            else {
                const bits = Number(prefix);
                if (!/^\d+$/.test(prefix) || bits > (family === 4 ? 32 : 128)) {
                    throw invalid(setting, `${JSON.stringify(entry)} has an invalid prefix length`);
                }
                list.addSubnet(base, bits, type);
            }
        }
    }
    return (address) => {
        // No peer address: the server is reached over a Unix socket, a local process (loopback)
        if (address === undefined)
            return trustsLoopback;
        return list.check(address, isIP(address) === 4 ? "ipv4" : "ipv6");
    };
}
/**
 * Resolves the client address of a request
 * The chain is read from the server outwards: the socket peer, then the header's addresses from right to left. The
 * client is the first address that isn't a trusted proxy (or the furthest one when all are). A client can only add
 * addresses to the left of what its proxy writes, so a spoofed value is never reached while the proxies are trusted
 * correctly. Works for X-Forwarded-For and for single-value headers (X-Real-IP).
 * @param req - Request (socket address and headers)
 * @param trust - Compiled `trust proxy` setting
 * @param header - Header holding the forwarded addresses (default "x-forwarded-for")
 * @returns The client address, or "unknown" without a socket address when no proxy is trusted
 */
export function resolveClientIp(req, trust, header = "x-forwarded-for") {
    var _a, _b;
    const peer = (_b = normalizeAddress((_a = req.socket) === null || _a === void 0 ? void 0 : _a.remoteAddress)) !== null && _b !== void 0 ? _b : undefined;
    if (!trust(peer, 0))
        return peer !== null && peer !== void 0 ? peer : "unknown";
    const raw = req.headers[header.toLowerCase()];
    const value = Array.isArray(raw) ? raw.join(",") : raw;
    const forwarded = value ? value.split(",").map((s) => s.trim()).filter(Boolean).reverse() : [];
    let client = peer !== null && peer !== void 0 ? peer : "unknown";
    for (let i = 0; i < forwarded.length; i++) {
        const address = normalizeAddress(forwarded[i]);
        if (!address)
            break; // not an address: stop at the last valid one
        client = address;
        if (!trust(address, i + 1))
            break;
    }
    return client;
}
//# sourceMappingURL=clientIp.js.map