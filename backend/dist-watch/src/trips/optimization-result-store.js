"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.encodeCandidateSnapshot = encodeCandidateSnapshot;
exports.readCandidateSnapshot = readCandidateSnapshot;
const node_util_1 = require("node:util");
const node_zlib_1 = require("node:zlib");
const gzipSnapshot = (0, node_util_1.promisify)(node_zlib_1.gzip);
const gunzipSnapshot = (0, node_util_1.promisify)(node_zlib_1.gunzip);
const COMPRESSED_ENCODING = 'gzip-base64-v1';
const COMPRESSION_THRESHOLD_BYTES = 128 * 1024;
function isRedisResultRef(value) {
    return Boolean(value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        value.storedInRedis === true &&
        typeof value.redisKey === 'string');
}
async function encodeCandidateSnapshot(payload) {
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized) < COMPRESSION_THRESHOLD_BYTES)
        return payload;
    const compressed = await gzipSnapshot(serialized);
    return { encoding: COMPRESSED_ENCODING, data: compressed.toString('base64') };
}
async function readCandidateSnapshot(queue, dbSnapshot) {
    if (dbSnapshot && typeof dbSnapshot === 'object' && 'encoding' in dbSnapshot
        && dbSnapshot.encoding === COMPRESSED_ENCODING) {
        if (!('data' in dbSnapshot) || typeof dbSnapshot.data !== 'string')
            return null;
        try {
            const decoded = await gunzipSnapshot(Buffer.from(dbSnapshot.data, 'base64'));
            return JSON.parse(decoded.toString('utf8'));
        }
        catch {
            return null;
        }
    }
    if (!isRedisResultRef(dbSnapshot)) {
        return dbSnapshot ?? null;
    }
    if (!queue)
        return null;
    try {
        const client = await queue.client;
        if (!client || typeof client.get !== 'function')
            return null;
        const raw = await client.get(dbSnapshot.redisKey);
        if (!raw)
            return null;
        return JSON.parse(raw);
    }
    catch {
        return null;
    }
}
//# sourceMappingURL=optimization-result-store.js.map