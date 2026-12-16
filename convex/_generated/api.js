/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx concave codegen`.
 * @module
 */

import { anyApi } from "convex/server";

const toReferencePath = Symbol.for("toReferencePath");

function makeComponentReference(referencePath, children) {
  return {
    ...children,
    [toReferencePath]: referencePath,
    [Symbol.toStringTag]: "FunctionReference",
  };
}

/**
 * A utility for referencing Convex functions in your app's API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export const api = anyApi;
export const internal = anyApi;

export const components = {
  auth: makeComponentReference("_reference/childComponent/auth", {
    public: makeComponentReference("_reference/childComponent/auth/public", {
      _internal_dangerous_signIn: makeComponentReference("_reference/childComponent/auth/public/_internal_dangerous_signIn"),
      _internal_dangerous_signUp: makeComponentReference("_reference/childComponent/auth/public/_internal_dangerous_signUp"),
      _internal_dangerous_signUpWithoutSession: makeComponentReference("_reference/childComponent/auth/public/_internal_dangerous_signUpWithoutSession"),
      getSession: makeComponentReference("_reference/childComponent/auth/public/getSession"),
      listSessions: makeComponentReference("_reference/childComponent/auth/public/listSessions"),
      markUserIdCreated: makeComponentReference("_reference/childComponent/auth/public/markUserIdCreated"),
      refresh: makeComponentReference("_reference/childComponent/auth/public/refresh"),
      revokeSessions: makeComponentReference("_reference/childComponent/auth/public/revokeSessions"),
      signOut: makeComponentReference("_reference/childComponent/auth/public/signOut")
    }),
    sessions: makeComponentReference("_reference/childComponent/auth/sessions", {
      deleteSessionTokens: makeComponentReference("_reference/childComponent/auth/sessions/deleteSessionTokens")
    })
  }),
  authPassword: makeComponentReference("_reference/childComponent/authPassword", {
    public: makeComponentReference("_reference/childComponent/authPassword/public", {
      _internal_dangerous_setPassword: makeComponentReference("_reference/childComponent/authPassword/public/_internal_dangerous_setPassword"),
      verifyPassword: makeComponentReference("_reference/childComponent/authPassword/public/verifyPassword")
    }),
    rateLimiter: makeComponentReference("_reference/childComponent/authPassword/rateLimiter", {
      lib: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/lib", {
        checkRateLimit: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/lib/checkRateLimit"),
        clearAll: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/lib/clearAll"),
        getServerTime: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/lib/getServerTime"),
        getValue: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/lib/getValue"),
        rateLimit: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/lib/rateLimit"),
        resetRateLimit: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/lib/resetRateLimit")
      }),
      time: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/time", {
        getServerTime: makeComponentReference("_reference/childComponent/authPassword/rateLimiter/time/getServerTime")
      })
    })
  }),
  authUsername: makeComponentReference("_reference/childComponent/authUsername", {
    public: makeComponentReference("_reference/childComponent/authUsername/public", {
      deleteUsername: makeComponentReference("_reference/childComponent/authUsername/public/deleteUsername"),
      getUserIdByUsername: makeComponentReference("_reference/childComponent/authUsername/public/getUserIdByUsername"),
      getUsername: makeComponentReference("_reference/childComponent/authUsername/public/getUsername"),
      setUsername: makeComponentReference("_reference/childComponent/authUsername/public/setUsername")
    })
  })
};
