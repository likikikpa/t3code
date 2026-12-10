import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import { API_MAX_BODY_BYTES } from "../http.ts";
import { KnownWorkspaces } from "../workspace/KnownWorkspaces.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import {
  buildAndInstallAndroidApp,
  captureAdbSnapshot,
  listAdbDevices,
  readAdbLogcat,
  runAdbDeviceAction,
  sendAdbInput,
} from "./adb.ts";
import {
  readAndroidLayout,
  resolveAndroidLayoutFile,
  resolveViewToSource,
  scanAndroidWorkspace,
  updateAndroidLayoutAttribute,
} from "./resolver.ts";
import { AndroidLayoutRequestError } from "./types.ts";

const NO_STORE = { "cache-control": "no-store" } as const;
const isLayoutRequestError = Schema.is(AndroidLayoutRequestError);

const authenticateAndroidLayoutRoute = Effect.fn("androidLayout.authenticate")(function* (
  scopes: readonly AuthEnvironmentScope[],
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  for (const scope of scopes) {
    if (!session.scopes.includes(scope)) return yield* failEnvironmentScopeRequired(scope);
  }
});

const jsonOk = (body: unknown) => HttpServerResponse.json(body, { status: 200, headers: NO_STORE });

const jsonError = (error: unknown, fallbackStatus: number) => {
  const tag = typeof error === "object" && error !== null && "_tag" in error ? error._tag : "";
  const status =
    tag === "EnvironmentAuthInvalidError"
      ? 401
      : tag === "EnvironmentScopeRequiredError" || tag === "UnknownWorkspaceError"
        ? 403
        : tag === "EnvironmentInternalError"
          ? 500
          : isLayoutRequestError(error) || tag === "SchemaError" || tag === "HttpServerError"
            ? 400
            : typeof error === "object" &&
                error !== null &&
                "code" in error &&
                error.code === "ENOENT"
              ? 404
              : fallbackStatus;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
        ? String(error.message)
        : typeof error === "object" && error !== null && "reason" in error
          ? String(error.reason)
          : String(error);
  return HttpServerResponse.json({ error: message }, { status, headers: NO_STORE });
};

function route<A, E, R>(
  method: "GET" | "POST",
  path: string,
  scopes: readonly AuthEnvironmentScope[],
  operation: Effect.Effect<A, E, R>,
  fallbackStatus = 502,
) {
  return HttpRouter.add(
    method,
    `/api/android-layout/${path}`,
    Effect.gen(function* () {
      yield* authenticateAndroidLayoutRoute(scopes);
      return yield* jsonOk(yield* operation);
    }).pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(API_MAX_BODY_BYTES)),
      Effect.catch((error) => jsonError(error, fallbackStatus)),
    ),
  );
}

const readDevice = [AuthOrchestrationReadScope];
const operateDevice = [AuthOrchestrationOperateScope];
const readWorkspace = [AuthOrchestrationReadScope, AuthFilesystemReadScope];
const writeWorkspace = [
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
];
const cwd = Schema.NonEmptyString;
const serialField = Schema.NonEmptyString;
const optionalString = Schema.optionalKey(Schema.String);
const optionalNumber = Schema.optionalKey(Schema.Number);
const resolveBody = Schema.Struct({
  cwd,
  resourceId: optionalString,
  text: optionalString,
  contentDesc: optionalString,
  hint: optionalString,
  className: optionalString,
  packageName: optionalString,
  activityName: optionalString,
  ancestorIds: Schema.optionalKey(Schema.Array(Schema.String)),
  siblingTexts: Schema.optionalKey(Schema.Array(Schema.String)),
  descendantTexts: Schema.optionalKey(Schema.Array(Schema.String)),
  nearbyTexts: Schema.optionalKey(Schema.Array(Schema.String)),
  inCompose: Schema.optionalKey(Schema.Boolean),
});
const inputBody = Schema.Struct({
  serial: serialField,
  action: Schema.Literals(["tap", "swipe", "key", "text"]),
  x: optionalNumber,
  y: optionalNumber,
  x2: optionalNumber,
  y2: optionalNumber,
  durationMs: optionalNumber,
  keycode: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  text: optionalString,
});
const deviceActionBody = Schema.Struct({
  serial: serialField,
  action: Schema.Literals([
    "dark-mode",
    "light-mode",
    "font-scale",
    "rotate-portrait",
    "rotate-landscape",
    "rotate-auto",
    "relaunch",
  ]),
  value: optionalNumber,
  packageName: optionalString,
});
const logcatQuery = Schema.Struct({
  serial: serialField,
  packageName: optionalString,
  level: Schema.optionalKey(Schema.Literals(["E", "W", "I", "D"])),
  limit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[+-]?\d+$/))),
});
const buildInstallBody = Schema.Struct({
  cwd,
  serial: serialField,
  task: optionalString,
  packageName: optionalString,
});
const xmlQuery = Schema.Struct({ cwd, path: Schema.NonEmptyString });
const attributeBody = Schema.Struct({
  ...xmlQuery.fields,
  startLine: Schema.Int,
  endLine: Schema.Int,
  name: Schema.NonEmptyString,
  value: Schema.NullOr(Schema.String),
});

class AndroidLayoutOperationError extends Schema.TaggedError<
  AndroidLayoutOperationError,
  { readonly brand: unique symbol }
>()("AndroidLayoutOperationError", {
  message: Schema.String,
  code: Schema.optionalKey(Schema.String),
}) {}

function run<A>(operation: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      isLayoutRequestError(cause)
        ? cause
        : new AndroidLayoutOperationError({
            message: cause instanceof Error ? cause.message : String(cause),
            ...(cause instanceof Error && "code" in cause && typeof cause.code === "string"
              ? { code: cause.code }
              : {}),
          }),
  });
}

const workspaceAccess = Effect.fnUntraced(function* (cwd: string) {
  const workspaces = yield* KnownWorkspaces;
  yield* workspaces.assertContains(cwd);
});

const openLayout = Effect.fnUntraced(function* (input: typeof xmlQuery.Type) {
  yield* workspaceAccess(input.cwd);
  return yield* run(() => resolveAndroidLayoutFile(input.cwd, input.path));
});

export const layer = Layer.mergeAll(
  route("GET", "devices", readDevice, run(listAdbDevices)),
  route(
    "GET",
    "snapshot",
    readDevice,
    Effect.gen(function* () {
      const { serial, includeHierarchy } = yield* HttpServerRequest.schemaSearchParams(
        Schema.Struct({ serial: serialField, includeHierarchy: optionalString }),
      );
      return yield* run((signal) =>
        captureAdbSnapshot(
          serial,
          signal,
          includeHierarchy !== "false" && includeHierarchy !== "0",
        ),
      );
    }),
  ),
  route(
    "POST",
    "device-action",
    operateDevice,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(deviceActionBody);
      return yield* run((signal) => runAdbDeviceAction(input, signal));
    }),
  ),
  route(
    "GET",
    "logcat",
    readDevice,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaSearchParams(logcatQuery);
      return yield* run((signal) => readAdbLogcat(input, signal));
    }),
  ),
  route(
    "POST",
    "build-install",
    writeWorkspace,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(buildInstallBody);
      yield* workspaceAccess(input.cwd);
      return yield* withWorkspaceLease(
        input.cwd,
        run((signal) => buildAndInstallAndroidApp(input, signal)),
      );
    }),
  ),
  route(
    "POST",
    "input",
    operateDevice,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(inputBody);
      yield* run((signal) => sendAdbInput(input, signal));
      return { ok: true };
    }),
  ),
  route(
    "POST",
    "resolve",
    readWorkspace,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(resolveBody);
      yield* workspaceAccess(input.cwd);
      return { matches: yield* run(() => resolveViewToSource(input)) };
    }),
    500,
  ),
  route(
    "GET",
    "workspace",
    readWorkspace,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaSearchParams(Schema.Struct({ cwd }));
      yield* workspaceAccess(input.cwd);
      return yield* run(() => scanAndroidWorkspace(input.cwd));
    }),
    500,
  ),
  route(
    "GET",
    "xml",
    readWorkspace,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaSearchParams(xmlQuery);
      const absolutePath = yield* openLayout(input);
      return yield* run(() => readAndroidLayout(input.path, absolutePath, input.cwd));
    }),
    500,
  ),
  route(
    "POST",
    "xml/attribute",
    writeWorkspace,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(attributeBody);
      const absolutePath = yield* openLayout(input);
      return yield* withWorkspaceLease(
        absolutePath,
        run(() =>
          updateAndroidLayoutAttribute({ ...input, absolutePath, relativePath: input.path }),
        ).pipe(Effect.uninterruptible),
      );
    }),
    500,
  ),
);
