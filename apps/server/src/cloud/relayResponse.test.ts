import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  filterRelayResponse,
  relayRequestError,
  shouldRetryRelayRequest,
} from "./relayResponse.ts";

const response = (
  status: number,
  body: string | Record<string, unknown>,
  headers?: Record<string, string>,
) =>
  HttpClientResponse.fromWeb(
    HttpClientRequest.post("https://relay.example.test/v1/client/environment-links"),
    typeof body === "string"
      ? new Response(body, { status, ...(headers ? { headers } : {}) })
      : Response.json(body, { status, ...(headers ? { headers } : {}) }),
  );

it("reports a transport failure category without exposing request or cause details", () => {
  const error = relayRequestError(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request: HttpClientRequest.post("https://relay.example.test/link?token=private-token"),
        description: "private transport details",
        cause: new Error("private cause details"),
      }),
    }),
  );

  expect(error).toMatchObject({ _tag: "RelayRequestError", rejection: "unavailable" });
  expect(error.message).toContain("TransportError");
  expect(error.message).toContain("network connection");
  expect(error.message).not.toContain("relay.example.test");
  expect(error.message).not.toContain("private");
  expect(shouldRetryRelayRequest(error)).toBe(true);
});

it.effect(
  "reports a relay request that hit its deadline as a timeout, not an unexpected response",
  () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.never.pipe(
        Effect.timeout("10 seconds"),
        Effect.mapError(relayRequestError),
        Effect.flip,
        Effect.forkChild,
      );
      yield* TestClock.adjust("10 seconds");
      const error = yield* Fiber.join(fiber);

      expect(error).toMatchObject({ _tag: "RelayRequestError", rejection: "unavailable" });
      expect(error.message).not.toContain("unexpected response");
      expect(error.message).toMatch(/timed out|did not respond/i);
    }),
);

it.effect("retries an expired link proof but not a revoked bearer, both 401", () =>
  Effect.gen(function* () {
    const expired = yield* filterRelayResponse(
      response(401, {
        _tag: "RelayEnvironmentLinkProofExpiredError",
        code: "environment_link_proof_expired",
        traceId: "trace-expired",
      }),
    ).pipe(Effect.mapError(relayRequestError), Effect.flip);
    const revoked = yield* filterRelayResponse(
      response(401, {
        _tag: "RelayAuthInvalidError",
        code: "auth_invalid",
        reason: "invalid_bearer",
        traceId: "trace-auth",
      }),
    ).pipe(Effect.mapError(relayRequestError), Effect.flip);

    expect(expired).toMatchObject({ _tag: "RelayRequestError", rejection: "unavailable" });
    expect(expired.message).toContain("Relay environment link proof expired");
    expect(expired.message).toContain("date and time");
    expect(expired.message).toContain("Trace ID: trace-expired");
    expect(shouldRetryRelayRequest(expired)).toBe(true);
    expect(revoked).toMatchObject({ rejection: "unauthorized" });
    expect(shouldRetryRelayRequest(revoked)).toBe(false);
  }),
);

const relayDate = "Thu, 24 Dec 2026 12:00:00 GMT";
const relayNow = Date.parse(relayDate);
const refusedProof = (reason: string, date?: string) =>
  response(
    401,
    { _tag: "RelayAuthInvalidError", code: "auth_invalid", reason, traceId: "trace-refused" },
    date === undefined ? undefined : { date },
  );

it.effect.each([
  { name: "61 s ahead of the relay", aheadSeconds: 61, retryable: true },
  { name: "59 s ahead: the relay still accepts that proof", aheadSeconds: 59, retryable: false },
  { name: "111 s behind the relay", aheadSeconds: -111, retryable: true },
  { name: "109 s behind: the proof has not expired", aheadSeconds: -109, retryable: false },
  { name: "in step with the relay", aheadSeconds: 0, retryable: false },
])(
  "a refused proof stamped by a clock $name is retryable: $retryable",
  ({ aheadSeconds, retryable }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(relayNow + aheadSeconds * 1_000);
      const error = yield* filterRelayResponse(refusedProof("not_authorized", relayDate), {
        localClockProof: true,
      }).pipe(Effect.mapError(relayRequestError), Effect.flip);

      expect(error.rejection).toBe(retryable ? "unavailable" : "unauthorized");
      expect(shouldRetryRelayRequest(error)).toBe(retryable);
      if (retryable) {
        expect(error.message).toContain("date and time");
        expect(error.message).toContain(aheadSeconds > 0 ? "ahead of" : "behind");
        expect(error.message).toContain("Trace ID: trace-refused");
      }
    }),
);

it.effect.each([
  { name: "the request carries no proof stamped by this clock", reason: "not_authorized" },
  { name: "the relay refused the bearer", reason: "invalid_bearer", localClockProof: true },
  { name: "the response has no Date", reason: "not_authorized", localClockProof: true, bare: true },
])("a 401 stays permanent on a skewed machine when $name", ({ reason, localClockProof, bare }) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(relayNow + 600_000);
    const error = yield* filterRelayResponse(
      refusedProof(reason, bare ? undefined : relayDate),
      localClockProof ? { localClockProof } : undefined,
    ).pipe(Effect.mapError(relayRequestError), Effect.flip);

    expect(error.rejection).toBe("unauthorized");
  }),
);

it.effect.each([
  { status: 403, attempts: 1 },
  { status: 429, attempts: 2 },
  { status: 503, attempts: 2 },
])("stops rejected startup links but retries temporary failures: $status", ({ status, attempts }) =>
  Effect.gen(function* () {
    let requests = 0;
    const result = yield* Effect.suspend(() => {
      requests++;
      return filterRelayResponse(response(requests === 1 ? status : 200, "{}"));
    }).pipe(
      Effect.mapError(relayRequestError),
      Effect.retry({ while: shouldRetryRelayRequest, times: 1 }),
      Effect.result,
    );
    expect(requests).toBe(attempts);
    expect(result._tag).toBe(attempts === 1 ? "Failure" : "Success");
  }),
);
