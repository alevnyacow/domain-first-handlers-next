import { defineHandler } from '@domain-first/handlers';
import {
    createEndpoint,
    invalidRequest,
    passthrough
} from '@domain-first/handlers-rest';
import { beforeEach, expect, rstest, test } from '@rstest/core';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { NextRequest } from 'next/server';
import { nextAdapter, nextEndpoints } from '../src';

const { setCookie } = rstest.hoisted(() => ({ setCookie: rstest.fn() }));

// `cookies()` works only inside a Next.js request scope
rstest.mock('next/headers', () => ({
    cookies: async () => ({ set: setCookie })
}));

beforeEach(() => {
    setCookie.mockReset();
});

const anySchema = <T>(): StandardSchemaV1<T, T> => ({
    '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value) => ({ value: value as T })
    }
});

const echo = defineHandler({
    inputSchema: anySchema<object>(),
    outputSchema: anySchema<object>(),
    handler: async (input) => input
});

const endpoint = createEndpoint({ errors: [invalidRequest()] })(nextAdapter);

const route = { method: 'post', path: ['test'] } as const;

const request = (
    path = '/',
    init?: ConstructorParameters<typeof NextRequest>[1]
) => new NextRequest(new URL(path, 'http://localhost'), init);

const readBody = endpoint(echo, { route })
    .input(() => ({ body: anySchema<object>() }))
    .mapInput(({ body }) => body);

test('body is read as JSON', async () => {
    const response = await readBody(
        request('/', { method: 'POST', body: JSON.stringify({ a: [1, 2] }) })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ a: [1, 2] });
});

test('invalid JSON body gives a JSON error response', async () => {
    const response = await readBody(
        request('/', { method: 'POST', body: '{' })
    );

    expect(response.ok).toBe(false);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ code: expect.any(String) });
});

test('form data is read from the request', async () => {
    const body = new FormData();
    body.set('name', 'Ann');
    const readFormData = endpoint(echo, { route })
        .input(() => ({ formData: anySchema<FormData>() }))
        .mapInput(({ formData }) => ({ name: formData.get('name') }));

    const response = await readFormData(request('/', { method: 'POST', body }));

    expect(await response.json()).toEqual({ name: 'Ann' });
});

test('query parameters are read, the last repeated one wins', async () => {
    const readQuery = endpoint(echo, { route })
        .input(() => ({ query: anySchema<Record<string, string>>() }))
        .mapInput(({ query }) => query);

    const response = await readQuery(request('/?a=1&b=x%20y&a=2'));

    expect(await response.json()).toEqual({ a: '2', b: 'x y' });
});

test('headers are read with lowercase names', async () => {
    const readHeaders = endpoint(echo, { route })
        .input(() => ({ headers: anySchema<Record<string, string>>() }))
        .mapInput(({ headers }) => headers);

    const response = await readHeaders(
        request('/', { headers: { 'X-Trace': 'abc' } })
    );

    expect(await response.json()).toEqual({ 'x-trace': 'abc' });
});

test('cookies are read as names to values', async () => {
    const readCookies = endpoint(echo, { route })
        .input(() => ({ cookies: anySchema<Record<string, string>>() }))
        .mapInput(({ cookies }) => cookies);

    const response = await readCookies(
        request('/', { headers: { Cookie: 'session=abc; theme=dark' } })
    );

    expect(await response.json()).toEqual({ session: 'abc', theme: 'dark' });
});

test('path parameters are empty when Next context has no params', async () => {
    expect(await nextAdapter.input.pathParams?.(request(), {})).toEqual({});
});

test('response has the headers and status code of the endpoint', async () => {
    const withHeaders = endpoint(echo, { route, successStatusCode: 201 })
        .input(() => ({}))
        .mapInput(() => ({ ok: true }))
        .output((schema) => ({
            body: schema,
            headers: anySchema<Record<string, string>>()
        }))
        .mapOutput((body) => ({
            body,
            headers: {
                'Content-Type': 'application/problem+json',
                'X-Trace': 'abc'
            }
        }));

    const response = await withHeaders(request());

    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toBe(
        'application/problem+json'
    );
    expect(response.headers.get('x-trace')).toBe('abc');
    expect(await response.json()).toEqual({ ok: true });
    expect(setCookie).not.toHaveBeenCalled();
});

test('response cookies are set with their configured options', async () => {
    const signIn = endpoint(echo, { route })
        .input(() => ({}))
        .mapInput(() => ({ ok: true }))
        .output(
            (schema) => ({
                body: schema,
                cookies: anySchema<Record<string, string>>()
            }),
            { cookies: { session: { httpOnly: true, maxAge: 60 } } }
        )
        .mapOutput((body) => ({
            body,
            cookies: { session: 'abc', theme: 'dark' }
        }));

    const response = await signIn(request());

    expect(await response.json()).toEqual({ ok: true });
    expect(setCookie.mock.calls).toEqual([
        ['session', 'abc', { httpOnly: true, maxAge: 60 }],
        ['theme', 'dark', undefined]
    ]);
});

test('cookies are set without any configuration', async () => {
    const setTheme = endpoint(echo, { route })
        .input(() => ({}))
        .mapInput(() => ({}))
        .output(() => ({ cookies: anySchema<Record<string, string>>() }))
        .mapOutput(() => ({ cookies: { theme: 'dark' } }));

    const response = await setTheme(request());

    expect(await response.text()).toBe('');
    expect(setCookie.mock.calls).toEqual([['theme', 'dark', undefined]]);
});

test('cookies are set for response formats', async () => {
    const download = endpoint(echo, { route })
        .input(() => ({}))
        .mapInput(() => ({}))
        .output(
            () => ({
                body: passthrough({ contentType: 'text/plain' }),
                cookies: anySchema<Record<string, string>>()
            }),
            { cookies: { seen: { httpOnly: false, maxAge: 10 } } }
        )
        .mapOutput(() => ({ body: 'raw', cookies: { seen: '1' } }));

    const response = await download(request());

    expect(await response.text()).toBe('raw');
    expect(setCookie.mock.calls).toEqual([
        ['seen', '1', { httpOnly: false, maxAge: 10 }]
    ]);
});

test('nextEndpoints picks the earlier of equally specific routes', async () => {
    const named = (name: string, param: string) =>
        endpoint(echo, {
            route: { method: 'get', path: ['users', `:${param}`] }
        })
            .input(() => ({}))
            .mapInput(() => ({ name }));
    const handler = nextEndpoints([
        named('first', 'id'),
        named('second', 'userId')
    ]);

    const response = await handler(request('/api/users/42'), {
        params: Promise.resolve({ path: ['users', '42'] })
    });

    expect(await response.json()).toEqual({ name: 'first' });
});
