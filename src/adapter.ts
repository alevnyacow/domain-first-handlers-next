import type {
    Adapter,
    CookiesConfiguration
} from '@domain-first/handlers-rest';
import { cookies } from 'next/headers';
import type { NextRequest, NextResponse } from 'next/server';

/**
 * Plain `jsonResponse` working without NextResponse extension.
 *
 * @param data response data
 * @param init response initialization
 * @returns Response object can be sent to a client
 */
function jsonResponse<T>(data: T, init?: ResponseInit) {
    return new Response(JSON.stringify(data), {
        ...init,
        headers: {
            'Content-Type': 'application/json',
            ...(init?.headers || {})
        }
    }) as any;
}

/**
 * Sets response cookies through `next/headers`, with the options
 * of `.output()` when there are any.
 */
async function setCookies(
    values: object | undefined,
    configuration: CookiesConfiguration = {}
) {
    if (!values) {
        return;
    }

    const cookiesProvider = await cookies();

    for (const [name, value] of Object.entries(values)) {
        const cookieConfig = configuration[name];
        cookiesProvider.set(
            name,
            value,
            cookieConfig
                ? {
                      maxAge: cookieConfig.maxAge,
                      httpOnly: cookieConfig.httpOnly
                  }
                : undefined
        );
    }
}

/**
 * Second argument Next.js passes to App Router route handlers.
 */
export type NextRouteContext = {
    params?: Promise<Record<string, string | string[] | undefined>>;
};

export const nextAdapter: Adapter<
    [request: NextRequest, context?: NextRouteContext],
    NextResponse
> = {
    input: {
        body: (x) => x.json(),
        pathParams: async (_, context) => (await context?.params) ?? {},
        queryParams: (x) =>
            Object.fromEntries(x.nextUrl.searchParams.entries()),
        cookies: (x) =>
            x.cookies.getAll().reduce(
                (acc, cur) => {
                    acc[cur.name] = cur.value;
                    return acc;
                },
                {} as Record<string, string>
            ),
        formData: (x) => x.formData(),
        headers: (x) => Object.fromEntries(x.headers.entries())
    },
    output: async (x) => {
        if (x.success) {
            await setCookies(x.cookies, x.configuration?.cookies);

            return jsonResponse(x.body, {
                headers: x.headers ?? {},
                status: x.statusCode
            });
        }

        return jsonResponse(x.error, { status: x.statusCode });
    },
    // bodies of response formats (e.g. `passthrough()`) are sent as is:
    // a stream stays the same object, so a client disconnect cancels it
    rawOutput: async (x) => {
        await setCookies(x.cookies, x.configuration?.cookies);

        return new Response(
            x.body as ConstructorParameters<typeof Response>[0],
            {
                headers: x.headers,
                status: x.statusCode
            }
        ) as any;
    }
};
