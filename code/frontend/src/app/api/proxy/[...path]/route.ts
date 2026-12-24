import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';

const BACKEND_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export async function GET(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const resolvedParams = await params;
  return proxyRequest(request, resolvedParams.path);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const resolvedParams = await params;
  return proxyRequest(request, resolvedParams.path);
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const resolvedParams = await params;
  return proxyRequest(request, resolvedParams.path);
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const resolvedParams = await params;
  return proxyRequest(request, resolvedParams.path);
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const resolvedParams = await params;
  return proxyRequest(request, resolvedParams.path);
}

async function proxyRequest(request: NextRequest, pathArray: string[]) {
  const path = pathArray.join('/');
  const searchParams = request.nextUrl.searchParams.toString();
  const queryString = searchParams ? `?${searchParams}` : '';
  const url = `${BACKEND_URL}/${path}${queryString}`;

  const cookieStore = await cookies();
  let token = cookieStore.get('auth-token')?.value;
  const refreshToken = cookieStore.get('refresh-token')?.value;

  const headers = new Headers(request.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  headers.delete('host');
  headers.delete('connection');
  headers.delete('content-length');

  const options: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers,
    redirect: 'manual',
    cache: 'no-store',
    duplex: 'half',
  };

  let bufferedBodyText: string | undefined;
  let bufferedFormData: FormData | undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const contentType = request.headers.get('content-type');
    if (contentType?.includes('multipart/form-data')) {
      // Remove browser boundary header so fetch generates matching boundary for new FormData
      headers.delete('content-type');
      bufferedFormData = await request.formData();
      options.body = bufferedFormData;
    } else {
      const bodyText = await request.text();
      if (bodyText) {
        bufferedBodyText = bodyText;
        options.body = bodyText;
      }
    }
  }

  try {
    let response = await fetch(url, options as RequestInit);
    let refreshedTokens: { accessToken: string; refreshToken?: string } | null =
      null;

    // Auto-refresh expired access token once using httpOnly refresh-token cookie (BR-AUTH-001)
    if (
      response.status === 401 &&
      refreshToken &&
      !path.startsWith('auth/')
    ) {
      try {
        const refreshRes = await fetch(`${BACKEND_URL}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
          cache: 'no-store',
        });
        if (refreshRes.ok) {
          const refreshData = (await refreshRes.json()) as {
            accessToken?: string;
            refreshToken?: string;
          };
          if (refreshData.accessToken) {
            token = refreshData.accessToken;
            refreshedTokens = {
              accessToken: refreshData.accessToken,
              refreshToken: refreshData.refreshToken,
            };
            const retryHeaders = new Headers(headers);
            retryHeaders.set('Authorization', `Bearer ${token}`);
            const retryOpts: RequestInit & { duplex?: 'half' } = {
              method: request.method,
              headers: retryHeaders,
              redirect: 'manual',
              cache: 'no-store',
              duplex: 'half',
              ...(bufferedFormData
                ? { body: bufferedFormData }
                : bufferedBodyText !== undefined
                  ? { body: bufferedBodyText }
                  : {}),
            };
            response = await fetch(url, retryOpts as RequestInit);
          }
        }
      } catch {
        // Ignore refresh error and return original 401
      }
    }

    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');

    const attachRefreshedCookies = (nextResp: NextResponse) => {
      if (refreshedTokens) {
        nextResp.cookies.set('auth-token', refreshedTokens.accessToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          maxAge: 7 * 24 * 60 * 60,
        });
        if (refreshedTokens.refreshToken) {
          nextResp.cookies.set('refresh-token', refreshedTokens.refreshToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            maxAge: 7 * 24 * 60 * 60,
          });
        }
      }
      return nextResp;
    };

    // Preserve real-time SSE streaming without buffering entire body
    const respContentType = response.headers.get('content-type') || '';
    if (respContentType.includes('text/event-stream') && response.body) {
      return attachRefreshedCookies(
        new NextResponse(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders,
        }),
      );
    }

    if (response.status === 204 || response.status === 304) {
      return attachRefreshedCookies(
        new NextResponse(null, {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders,
        }),
      );
    }

    const responseBody = await response.arrayBuffer();

    return attachRefreshedCookies(
      new NextResponse(responseBody, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      }),
    );
  } catch (error: unknown) {
    console.error('Proxy Error:', error);
    return NextResponse.json(
      {
        message: 'Internal Proxy Error',
        error: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 },
    );
  }
}
