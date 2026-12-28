/**
 * Value of the `trust proxy` setting (same model as Express):
 * - `false` (default): no proxy is trusted, the client is the socket address
 * - `true`: every proxy is trusted, the client is the leftmost address of the header
 * - a number `n`: the `n` hops closest to the server are trusted (behind one nginx: `1`)
 * - addresses, CIDRs or presets ("loopback", "linklocal", "uniquelocal"), as an array or a comma-separated string:
 *   those proxies are trusted
 */
export type TrustProxySetting = boolean | number | string | string[];
/** Tells whether the address at `hop` (0 = the socket peer) is a trusted proxy */
export type TrustFunction = (address: string | undefined, hop: number) => boolean;
/**
 * Normalizes an address: IPv4-mapped IPv6 to IPv4, brackets and ports removed
 * @returns The address, or null when it isn't an IP address
 */
export declare function normalizeAddress(value: string | undefined | null): string | null;
/**
 * Compiles a `trust proxy` setting into a trust function
 * @throws {Error} - On an invalid setting (checked when the setting is set)
 */
export declare function compileTrust(setting: TrustProxySetting): TrustFunction;
type RequestLike = {
    socket?: {
        remoteAddress?: string;
    };
    headers: Record<string, string | string[] | undefined>;
};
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
export declare function resolveClientIp(req: RequestLike, trust: TrustFunction, header?: string): string;
export {};
