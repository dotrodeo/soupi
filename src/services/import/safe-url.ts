// Recipe import opens URLs that users paste (and links the AI picks) in headless
// Chromium on the server. Without a check, a URL could reach the server's own
// network: localhost, the Docker network (the database) or the home LAN. Only
// http(s) URLs whose host resolves to public addresses are allowed, for the page
// and for every request it makes.
import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [network, prefix] of [
    ['0.0.0.0', 8], // "this network"
    ['10.0.0.0', 8], // private
    ['100.64.0.0', 10], // carrier-grade NAT
    ['127.0.0.0', 8], // loopback
    ['169.254.0.0', 16], // link-local, cloud metadata
    ['172.16.0.0', 12], // private (Docker networks)
    ['192.0.0.0', 24], // IETF protocol assignments
    ['192.168.0.0', 16], // private (home LAN)
    ['198.18.0.0', 15], // benchmarking
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4], // reserved, broadcast
] as const) {
    blocked.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
    ['::', 128], // unspecified
    ['::1', 128], // loopback
    ['64:ff9b::', 96], // NAT64 (wraps an IPv4 address)
    ['fc00::', 7], // unique local
    ['fe80::', 10], // link-local
    ['ff00::', 8], // multicast
] as const) {
    blocked.addSubnet(network, prefix, 'ipv6');
}

/** A lookup that remembers each host's answer, for the many requests of one page. */
export function cachedLookup(): (host: string) => Promise<string[]> {
    const cache = new Map<string, Promise<string[]>>();
    return (host) => {
        let addresses = cache.get(host);
        if (!addresses) {
            addresses = resolveHost(host);
            cache.set(host, addresses);
        }
        return addresses;
    };
}

/** Whether an IP address is on a private, local or reserved network. */
export function isPrivateAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 0) return true;
    // IPv4-mapped IPv6 (::ffff:127.0.0.1) is checked against the IPv4 ranges too.
    return blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Whether import may load this URL: http(s), and every address its host
 * resolves to is public. `lookup` is cached per host by the caller when given.
 */
export async function isSafeUrl(
    value: string,
    lookup: (host: string) => Promise<string[]> = resolveHost,
): Promise<boolean> {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    // URL keeps IPv6 literals in brackets.
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
    try {
        const addresses = await lookup(host);
        return addresses.length > 0 && !addresses.some(isPrivateAddress);
    } catch {
        // A host that doesn't resolve can't be loaded anyway.
        return false;
    }
}

async function resolveHost(host: string): Promise<string[]> {
    if (isIP(host)) return [host];
    const results = await dns.lookup(host, { all: true, verbatim: true });
    return results.map(({ address }) => address);
}
