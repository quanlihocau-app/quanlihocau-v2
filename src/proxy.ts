import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

import { classifyAuthCookies } from '@/lib/stale-auth-cookie'

const COOKIE_NAME = 'qa_session'

// Danh sách các route bảo vệ yêu cầu đăng nhập
const protectedPrefixes = [
  '/dashboard',
  '/sessions',
  '/chot-ca',
  '/canh-bao',
  '/facilities',
  '/reports',
  '/inventory',
  '/settings',
  '/pricing',
  '/fish-types',
  '/fish-buybacks',
  '/customers',
  '/expenses',
  '/cashbook',
  '/invoices',
  '/admin',
]

// Pattern nhận diện các công cụ scan lỗ hổng tự động và malicious bots
const BAD_BOT_PATTERN = /(sqlmap|nikto|wpscan|masscan|zgrab|acunetix|nessus|nmap|havij|morfeus|dirbuster)/i

// In-Memory Rate Limiter cho Edge/Node.js Middleware
interface RateLimitBucket {
  count: number
  resetTime: number
}

const rateLimitMap = new Map<string, RateLimitBucket>()

export function resetInMemoryRateLimit(): void {
  rateLimitMap.clear()
}
let lastCleanup = Date.now()

function checkRateLimit(ip: string, isAuthRoute: boolean): { allowed: boolean; retryAfter: number; remaining: number; limit: number } {
  const now = Date.now()
  const windowMs = 60 * 1000 // Cửa sổ trượt 1 phút

  // Tự động dọn dẹp các IP đã hết hạn sau mỗi 2 phút để chống memory leak
  if (now - lastCleanup > 120 * 1000) {
    lastCleanup = now
    for (const [key, bucket] of rateLimitMap.entries()) {
      if (now > bucket.resetTime) {
        rateLimitMap.delete(key)
      }
    }
  }

  // Cấu hình ngưỡng giới hạn
  const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip.startsWith('192.168.') || process.env.NODE_ENV === 'test'
  const limit = isLoopback ? 1000 : isAuthRoute ? 25 : 120
  const bucketKey = `${ip}:${isAuthRoute ? 'auth' : 'api'}`

  const current = rateLimitMap.get(bucketKey)

  if (!current || now > current.resetTime) {
    // Giới hạn kích thước map chống tràn RAM khi bị flood nhiều IP giả trên VPS
    if (rateLimitMap.size >= 10_000) {
      for (const [key, bucket] of rateLimitMap.entries()) {
        if (now > bucket.resetTime || rateLimitMap.size >= 10_000) {
          rateLimitMap.delete(key)
          if (rateLimitMap.size < 8_000) break
        }
      }
    }
    rateLimitMap.set(bucketKey, { count: 1, resetTime: now + windowMs })
    return { allowed: true, retryAfter: 0, remaining: limit - 1, limit }
  }

  if (current.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((current.resetTime - now) / 1000))
    return { allowed: false, retryAfter, remaining: 0, limit }
  }

  current.count += 1
  return { allowed: true, retryAfter: 0, remaining: limit - current.count, limit }
}

function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('X-Frame-Options', 'SAMEORIGIN')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), serial=(self), usb=(self)')
  response.headers.set('X-XSS-Protection', '1; mode=block')
  response.headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')

  if (process.env.NODE_ENV === 'production') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }

  // Content-Security-Policy (CSP) bảo vệ chống XSS, Script Injection và Clickjacking
  // Lưu ý: Cần mở kết nối tới loopback (127.0.0.1/localhost) để giao tiếp với bộ hỗ trợ in PrintBridge (cổng 17858)
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https: https://img.vietqr.io https://*.googleusercontent.com",
    "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* https://accounts.google.com https://*.googleapis.com https://api.vietqr.io wss: ws:",
    "frame-src 'self' https://accounts.google.com",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ')
  response.headers.set('Content-Security-Policy', csp)

  return response
}

function nextWithMeta(request: NextRequest, requestHeaders?: Headers): NextResponse {
  const headers = requestHeaders ?? new Headers(request.headers)
  headers.set('x-ql-method', request.method)
  headers.set('x-ql-pathname', request.nextUrl.pathname)
  return applySecurityHeaders(NextResponse.next({ request: { headers } }))
}

function stripCookieHeader(request: NextRequest, stale: string[]): Headers {
  const headers = new Headers(request.headers)
  if (stale.length === 0) return headers
  const drop = new Set(stale)
  const kept = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false
      const name = part.split('=')[0]?.trim() ?? ''
      return !drop.has(name)
    })
  if (kept.length === 0) headers.delete('cookie')
  else headers.set('cookie', kept.join('; '))
  return headers
}

function expireStaleCookies(response: NextResponse, stale: string[]): void {
  for (const name of stale) {
    const secure = name.startsWith('__Secure-') || name.startsWith('__Host-') || process.env.NODE_ENV === 'production'
    response.cookies.set(name, '', {
      httpOnly: true,
      path: '/',
      maxAge: 0,
      sameSite: 'lax',
      secure,
    })
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const userAgent = request.headers.get('user-agent') || ''

  // 1. Chặn các scanner/bot độc hại tấn công thăm dò
  if (BAD_BOT_PATTERN.test(userAgent)) {
    return new NextResponse(JSON.stringify({ error: 'Access denied: Malicious automated agent detected' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // 2. Chống tấn công CSRF cho các yêu cầu thay đổi dữ liệu (POST, PUT, PATCH, DELETE) tới API
  const method = request.method.toUpperCase()
  const isStateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
  if (isStateChanging && pathname.startsWith('/api')) {
    // Miễn trừ Webhook ngân hàng bên ngoài và các endpoint xác thực
    const isWebhookOrAuth = pathname.startsWith('/api/webhooks') || pathname.startsWith('/api/auth')
    if (!isWebhookOrAuth) {
      const origin = request.headers.get('origin')
      if (origin) {
        try {
          const originHost = new URL(origin).host.toLowerCase()
          const hostHeader = (request.headers.get('x-forwarded-host') || request.headers.get('host') || '').toLowerCase().split(',')[0].trim()

          const isLocalhostHost =
            originHost === 'localhost' ||
            originHost.startsWith('localhost:') ||
            originHost === '127.0.0.1' ||
            originHost.startsWith('127.0.0.1:') ||
            originHost === 'isolated.local' ||
            originHost.startsWith('isolated.local:')
          const isDevOrTest = process.env.NODE_ENV !== 'production' && isLocalhostHost
          const isMatch = originHost === hostHeader || isDevOrTest

          if (!isMatch) {
            return new NextResponse(
              JSON.stringify({ error: 'Yêu cầu bị từ chối: Nguồn gốc không hợp lệ (Cross-Origin Mutation Forbidden).' }),
              {
                status: 403,
                headers: { 'Content-Type': 'application/json' },
              }
            )
          }
        } catch {
          return new NextResponse(
            JSON.stringify({ error: 'Nguồn gốc yêu cầu không hợp lệ.' }),
            {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            }
          )
        }
      }
    }
  }

  // 3. Rate Limiting cho API routes
  if (pathname.startsWith('/api')) {
    // Miễn áp dụng rate limit cho Webhook thanh toán và Health check ping
    const isExempt = pathname.startsWith('/api/webhooks') || pathname === '/api/ping'
    
    if (!isExempt) {
      const forwardedFor = request.headers.get('x-forwarded-for')
      const ip = (forwardedFor ? forwardedFor.split(',')[0].trim() : request.headers.get('x-real-ip')) || '127.0.0.1'
      const isAuthRoute = pathname.startsWith('/api/auth') || pathname === '/api/register'

      const rateCheck = checkRateLimit(ip, isAuthRoute)

      if (!rateCheck.allowed) {
        const response = new NextResponse(
          JSON.stringify({
            error: 'Too many requests. Vui lòng thử lại sau giây lát để đảm bảo an toàn hệ thống.',
            code: 'RATE_LIMIT_EXCEEDED',
          }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': String(rateCheck.retryAfter),
              'X-RateLimit-Limit': String(rateCheck.limit),
              'X-RateLimit-Remaining': '0',
            },
          }
        )
        return applySecurityHeaders(response)
      }
    }

    return nextWithMeta(request)
  }

  // 3. Cookie phiên không giải mã được (ví dụ sau khi xoay NEXTAUTH_SECRET)
  //    bị xóa và bỏ qua. Request hiện tại không còn thấy cookie hỏng, nên
  //    trang đăng nhập hiện ra thay vì 500 / vòng lặp.
  let stale: string[] = []
  let authenticated = false
  try {
    const classified = await classifyAuthCookies(request)
    stale = classified.stale
    authenticated = classified.authenticated
  } catch (error) {
    console.error('[auth] session cookie check failed:', error instanceof Error ? error.name : 'unknown')
    authenticated = Boolean(
      request.cookies.get(COOKIE_NAME)?.value ||
      request.cookies.get('next-auth.session-token')?.value ||
      request.cookies.get('__Secure-next-auth.session-token')?.value,
    )
  }
  const forwardedHeaders = stripCookieHeader(request, stale)

  // 4. Kiểm tra xem request có thuộc route được bảo vệ không
  const isProtected = protectedPrefixes.some((prefix) => pathname.startsWith(prefix))

  if (!isProtected) {
    const response = nextWithMeta(request, forwardedHeaders)
    expireStaleCookies(response, stale)
    return response
  }

  if (authenticated) {
    const response = nextWithMeta(request, forwardedHeaders)
    expireStaleCookies(response, stale)
    return response
  }

  // Nếu chưa đăng nhập, điều hướng sang /login kèm param redirect
  const forwardedHost = request.headers.get('x-forwarded-host') || request.headers.get('host')
  const proto = request.headers.get('x-forwarded-proto') || 'https'
  const isInternal = !forwardedHost || forwardedHost.includes('0.0.0.0') || forwardedHost.startsWith('app:')
  const nextOrigin = request.nextUrl?.origin
  const base = isInternal
    ? (nextOrigin && !nextOrigin.includes('0.0.0.0') && !nextOrigin.startsWith('app:')
        ? nextOrigin
        : (process.env.NEXTAUTH_URL || 'https://quanlihocau.com'))
    : `${proto}://${forwardedHost}`
  const loginUrl = new URL('/login', base)
  const redirectPath = `${pathname}${request.nextUrl.search}`
  loginUrl.searchParams.set('redirect', redirectPath)
  const response = applySecurityHeaders(NextResponse.redirect(loginUrl))
  expireStaleCookies(response, stale)
  return response
}

export const config = {
  matcher: [
    /*
     * Áp dụng middleware cho toàn bộ app & API routes.
     * Bỏ qua các file tĩnh:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, sitemap.xml, robots.txt, opengraph-image
     */
    '/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt|opengraph-image).*)',
  ],
}


