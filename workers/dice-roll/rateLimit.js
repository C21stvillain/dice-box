// Light abuse protection for a friendly table: no client address may fire rolls without end.
// A burst of 30 rolls, then 1 a second (60 a minute); players behind one router share it.
export const bucketLimits = { burst: 30, refillPerSecond: 1 }
// The `ROLL_LIMITER` binding in wrangler.toml allows the same first minute (30 + 60) across instances.
export const bindingPeriodSeconds = 60

// shortcut: held in this instance's memory and forgotten with it, so best effort; the binding covers the rest.
const buckets = new Map()
const MAX_TRACKED_CLIENTS = 5000

// 0 when the request may run, else the seconds until the next one may.
export const takeToken = (key, now = Date.now()) => {
	const { burst, refillPerSecond } = bucketLimits
	if (buckets.size >= MAX_TRACKED_CLIENTS && !buckets.has(key)) {
		buckets.clear()
	}
	const bucket = buckets.get(key) || { tokens: burst, at: now }
	bucket.tokens = Math.min(burst, bucket.tokens + (now - bucket.at) / 1000 * refillPerSecond)
	bucket.at = now
	buckets.set(key, bucket)
	if (bucket.tokens < 1) {
		return Math.ceil((1 - bucket.tokens) / refillPerSecond)
	}
	bucket.tokens -= 1
	return 0
}

export const retryAfterSeconds = async (request, env = {}) => {
	// Cloudflare sets this header itself; without it (local runs) there is nobody to tell apart.
	const client = request.headers.get('CF-Connecting-IP')
	if (!client) {
		return 0
	}
	const wait = takeToken(client)
	if (wait || !env.ROLL_LIMITER) {
		return wait
	}
	try {
		const { success } = await env.ROLL_LIMITER.limit({ key: client })
		return success ? 0 : bindingPeriodSeconds
	} catch (error) {
		console.warn('ROLL_LIMITER failed:', error?.message)
		return 0
	}
}
