/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx concave codegen`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as crons from "../crons.js";
import type * as digest from "../digest.js";
import type * as journal from "../journal.js";
import type * as lots from "../lots.js";
import type * as points from "../points.js";
import type * as products from "../products.js";
import type * as protected_ from "../protected.js";
import type * as scanner from "../scanner.js";
import type * as shipments from "../shipments.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

/**
 * A utility for referencing Convex functions in your app's API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
declare const fullApi: ApiFromModules<{
  "auth": typeof auth;
  "crons": typeof crons;
  "digest": typeof digest;
  "journal": typeof journal;
  "lots": typeof lots;
  "points": typeof points;
  "products": typeof products;
  "protected": typeof protected_;
  "scanner": typeof scanner;
  "shipments": typeof shipments;
}>;

export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: {
    public: {
      _internal_dangerous_signIn: FunctionReference<"mutation", "internal", any, any>,
      _internal_dangerous_signUp: FunctionReference<"mutation", "internal", any, any>,
      _internal_dangerous_signUpWithoutSession: FunctionReference<"mutation", "internal", any, any>,
      getSession: FunctionReference<"query", "internal", any, any>,
      listSessions: FunctionReference<"query", "internal", any, any>,
      markUserIdCreated: FunctionReference<"mutation", "internal", any, any>,
      refresh: FunctionReference<"mutation", "internal", any, any>,
      revokeSessions: FunctionReference<"mutation", "internal", any, any>,
      signOut: FunctionReference<"mutation", "internal", any, any>
    },
    sessions: {
      deleteSessionTokens: FunctionReference<"mutation", "internal", any, any>
    }
  },
  authPassword: {
    public: {
      _internal_dangerous_setPassword: FunctionReference<"mutation", "internal", any, any>,
      verifyPassword: FunctionReference<"mutation", "internal", any, any>
    },
    rateLimiter: {
      lib: {
        checkRateLimit: FunctionReference<"query", "internal", any, any>,
        clearAll: FunctionReference<"mutation", "internal", any, any>,
        getServerTime: FunctionReference<"mutation", "internal", any, any>,
        getValue: FunctionReference<"query", "internal", any, any>,
        rateLimit: FunctionReference<"mutation", "internal", any, any>,
        resetRateLimit: FunctionReference<"mutation", "internal", any, any>
      },
      time: {
        getServerTime: FunctionReference<"mutation", "internal", any, any>
      }
    }
  },
  authUsername: {
    public: {
      deleteUsername: FunctionReference<"mutation", "internal", any, any>,
      getUserIdByUsername: FunctionReference<"query", "internal", any, any>,
      getUsername: FunctionReference<"query", "internal", any, any>,
      setUsername: FunctionReference<"mutation", "internal", any, any>
    }
  }
};
