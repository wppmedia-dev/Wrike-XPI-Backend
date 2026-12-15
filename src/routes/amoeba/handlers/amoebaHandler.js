import { getDatahubDataById } from "../../../utils/wrike";
import { GetResponseWithStatusCode } from "../../../utils/node-fetch";
import redisClient from "../../../utils/redis";

import { getCachedWrikeCredentials } from "../../../utils/wrikeCredentials";

export const AmoebaHandler = (wrikeToken, req, environmentName) => {
  return new Promise(async (resolve, reject) => {
    try {
      if (!wrikeToken) {
        return reject({
          statusCode: 403,
          message:
            "Failed authorization! User is not authorized to access the service.",
        });
      }

      // Get Datahub IDs from cache based on environment
      const moduleDatahubId = getDatahubIdForEnvironment(
        environmentName,
        "xpiApiModulesDatahubId",
        "DATAHUB_AMOEBA_MODULE_ID",
      );
      const serviceDatahubId = getDatahubIdForEnvironment(
        environmentName,
        "xpiApiServicesDatahubId",
        "DATAHUB_AMOEBA_SERVICE_ID",
      );

      if (!moduleDatahubId) {
        return reject({
          statusCode: 400,
          message:
            "Feature under construction! We're cooking up something amazing - check back soon!",
        });
      }

      const { moduleSlug, serviceSlug } = req?.params;

      let isServiceSlugExist = serviceSlug && !serviceSlug.includes(":");

      if (isServiceSlugExist && !serviceDatahubId) {
        return reject({
          statusCode: 400,
          message:
            "Feature under construction! We're cooking up something amazing - check back soon!",
        });
      }

      if (!moduleSlug) {
        return reject({
          statusCode: 400,
          message:
            "Missing parameter! Required parameter 'moduleSlug' is missing.",
        });
      }

      // Get mapping configuration

      let filter = [
        {
          fieldName: "module slug",
          value: moduleSlug,
        },
      ];

      if (isServiceSlugExist)
        filter.push({
          fieldName: "service slug",
          value: serviceSlug,
        });

      const datahubId = isServiceSlugExist ? serviceDatahubId : moduleDatahubId;

      if (!datahubId)
        return reject({
          message: "Missing datahubId",
        });

      let datahubRecords = await getDatahubDataById(
        wrikeToken,
        datahubId,
        filter,
        false,
      );

      if (!datahubRecords || (datahubRecords?.length ?? 0) == 0) {
        if (!isServiceSlugExist)
          return reject({
            statusCode: 404,
            message: `Custom field mapping not found for moduleSlug: ${moduleSlug}`,
          });

        datahubRecords = await getDatahubDataById(
          wrikeToken,
          moduleDatahubId,
          [filter[0]],
          false,
        );

        if (!datahubRecords || (datahubRecords?.length ?? 0) == 0) {
          return reject({
            statusCode: 404,
            message: `Custom field mapping not found for moduleSlug: ${moduleSlug}`,
          });
        } else {
          isServiceSlugExist = false;
        }
      }

      if (datahubRecords?.length > 1)
        return reject({
          statusCode: 409,
          message: `Multiple amoeba module mappings found for moduleSlug: ${moduleSlug}`,
        });

      // -------------------- Flag variables from datahub values --------------------
      const isEnabled = datahubRecords[0]["enabled"];

      const isWrikeToken = isServiceSlugExist
        ? (datahubRecords[0]["service features"]?.includes(
            "XPI Token Exchange",
          ) ?? false)
        : (datahubRecords[0]["module features"]?.includes(
            "XPI Token Exchange",
          ) ?? false);

      const targetUrl = isServiceSlugExist
        ? datahubRecords[0]["target service url"]
        : datahubRecords[0]["target base url"];

      const isAuthFree =
        datahubRecords[0]["service features"]?.includes(
          "No Authentication Token",
        ) ?? false;

      const isCacheable =
        datahubRecords[0]["service features"]?.includes("Cache Response") ??
        false;

      let serviceConfig = {};

      // -------------------- Condition Validations --------------------
      if (datahubRecords[0]["service config"]) {
        try {
          serviceConfig = JSON.parse(datahubRecords[0]["service config"]);
        } catch (parseError) {
          return reject({
            message:
              "Invalid JSON: 'Service Config' data format is not a valid JSON",
          });
        }
      }

      if (isServiceSlugExist && isEnabled === false)
        return reject({ message: "The service slug is disabled" });

      if (!targetUrl)
        return reject({
          statusCode: 404,
          message: `Target URL not found for ${
            isServiceSlugExist ? "serviceSlug" : "moduleSlug"
          }: ${serviceSlug || moduleSlug}`,
        });

      // Extract request details for the target API call
      const method = req.method.toUpperCase();
      const originalUrl = req.url;

      // -------------------- Redis Caching data check --------------------
      // Generate cache key
      // The token id is part of the key: a target behind token exchange can
      // answer differently per caller, and a hit skips the call (and with it
      // the target's own authorisation), so entries must never be shared
      // between tokens.
      const cacheKey = redisClient.generateKey(
        "amoeba_data",
        datahubId,
        req.tokenId ?? "no-token",
        originalUrl?.replace("/api/v1/wrikexpi/amoeba/", ""),
      );

      // Try to get from cache first
      if (isCacheable) {
        try {
          const cachedData = await redisClient.get(cacheKey);
          if (cachedData) {
            // console.log(`Cache hit for datahub ${datahubId}`);
            return resolve(cachedData);
          }
          // console.log(`Cache miss for datahub ${datahubId}`);
        } catch (cacheError) {
          console.warn(
            "Cache read error, proceeding without cache:",
            cacheError,
          );
        }
      }

      // -------------------- Extract path after moduleSlug/serviceSlug --------------------
      let targetPath = "";
      if (isServiceSlugExist) {
        // Pattern: /amoeba/moduleSlug/serviceSlug/remaining/path
        const pathPattern = `/amoeba/${moduleSlug}/${serviceSlug}`;
        const pathIndex = originalUrl.indexOf(pathPattern);
        if (pathIndex !== -1) {
          const afterServiceSlug = originalUrl.substring(
            pathIndex + pathPattern.length,
          );
          targetPath = afterServiceSlug;
        }
      } else {
        // Pattern: /amoeba/moduleSlug/remaining/path
        const pathPattern = `/amoeba/${moduleSlug}`;
        const pathIndex = originalUrl.indexOf(pathPattern);
        if (pathIndex !== -1) {
          const afterModuleSlug = originalUrl.substring(
            pathIndex + pathPattern.length,
          );

          // Remove route parameter placeholders like /:service_slug or /:anything
          targetPath = afterModuleSlug.replace(/\/:[^\/]+/g, "");

          // Clean up any double slashes that might result from the removal
          targetPath = targetPath.replace(/\/+/g, "/");

          // Remove leading slash if it's just a single slash
          if (targetPath === "/") {
            targetPath = "";
          }
        }
      }

      // Construct the full target URL with proper HTML entity decoding
      let fullTargetUrl = decodeHtmlEntities(targetUrl);

      if (targetPath) {
        // Only append path for regular APIs, not Logic App webhooks
        // Handle query parameter merging properly
        const hasQueryInTarget = fullTargetUrl.includes("?");
        const hasQueryInPath = targetPath.includes("?");

        if (hasQueryInTarget && hasQueryInPath) {
          // Both target URL and path have query params - merge them with &
          const [pathPart, queryPart] = targetPath.split("?", 2);
          fullTargetUrl = fullTargetUrl.endsWith("/")
            ? fullTargetUrl.slice(0, -1) + pathPart + "&" + queryPart
            : fullTargetUrl + pathPart + "&" + queryPart;
        } else {
          // Normal case - just append the path
          fullTargetUrl = fullTargetUrl.endsWith("/")
            ? fullTargetUrl.slice(0, -1) + targetPath
            : fullTargetUrl + targetPath;
        }
      }

      // Validate the final URL
      try {
        new URL(fullTargetUrl);
      } catch (urlError) {
        return reject({
          statusCode: 400,
          message: "Invalid target URL format after decoding",
          details: {
            originalUrl: targetUrl,
            decodedUrl: fullTargetUrl,
            error: urlError.message,
          },
        });
      }

      // The path suffix comes from the caller. It may extend the configured
      // target, never move the call to another host or above the target path.
      if (
        targetPath &&
        !staysWithinTarget(decodeHtmlEntities(targetUrl), fullTargetUrl)
      )
        return reject({
          statusCode: 400,
          message: "Request path is not allowed for this target",
        });

      // The destination comes from a datahub record, and it may be about to
      // receive a Wrike token, so it has to pass the outbound policy first.
      const targetPolicyError = checkTargetPolicy(fullTargetUrl);
      if (targetPolicyError)
        return reject({ statusCode: 400, message: targetPolicyError });

      // Call the normalized, validated URL (dot segments resolved, origin and
      // path already checked above) rather than the raw concatenated string.
      const safeTargetUrl = new URL(fullTargetUrl).href;

      // -------------------- Executing target API call --------------------
      // Prepare headers for the target API
      // This is a proxy, so the caller's headers go through to the next stage
      // as they came in, minus the ones that describe the inbound connection
      // and the ones that identify the caller to this service or its network.
      const targetHeaders = {};
      for (const [name, value] of Object.entries(req.headers || {})) {
        const key = name.toLowerCase();
        if (
          HOP_BY_HOP_HEADERS.has(key) ||
          CALLER_IDENTITY_HEADERS.has(key) ||
          value === undefined
        )
          continue;
        targetHeaders[key] = value;
      }

      targetHeaders["content-type"] =
        targetHeaders["content-type"] || "application/json";
      targetHeaders["accept"] = targetHeaders["accept"] || "application/json";

      // Authorization is the one header this service decides. The caller's own
      // authorization header is their credential to THIS service (Basic / JWE),
      // so it is never handed on to a destination. What is sent instead is, in
      // order: a Wrike token the caller supplied in x-wrike-token (passed as-is,
      // Wrike validates it on the destination call), the exchanged Wrike token,
      // or nothing.
      delete targetHeaders["authorization"];
      delete targetHeaders["x-wrike-token"];

      const callerWrikeToken = String(req.headers?.["x-wrike-token"] ?? "")
        .replace(/^Bearer\s+/i, "")
        .trim();

      if (!isAuthFree) {
        if (callerWrikeToken)
          targetHeaders["authorization"] = `Bearer ${callerWrikeToken}`;
        else if (isWrikeToken)
          targetHeaders["authorization"] = `Bearer ${wrikeToken}`;
      }

      // Make the API call to the target URL
      const targetResponse = await GetResponseWithStatusCode(
        safeTargetUrl,
        method,
        targetHeaders,
        req.rawFormBody
          ? req.rawFormBody
          : req.body
            ? req.body
            : ["POST", "PUT", "PATCH"].includes(method)
              ? {}
              : undefined,
        Boolean(req.rawFormBody),
      );

      if (targetResponse?.status >= 400)
        return reject({ data: targetResponse?.data });

      // Cache the result if caching is enabled
      if (isCacheable && targetResponse?.data) {
        // Parse TTL from service config (ISO 8601 duration format like "PT1H")
        let ttl = parseInt(process.env.REDIS_DEFAULT_TTL) || 3600; // Default fallback

        const configTtl = serviceConfig?.["cacheresponse"]?.["expiryperiod"];
        if (configTtl) {
          const parsedTtl = parseDurationToSeconds(configTtl);
          if (parsedTtl === null) {
            return reject({
              statusCode: 400,
              message: `Invalid cache expiry duration format: '${configTtl}'. Expected ISO 8601 duration format (e.g., PT1H for 1 hour, P1D for 1 day, PT30M for 30 minutes).`,
            });
          }
          if (parsedTtl > 0) {
            ttl = parsedTtl;
          }
        }

        try {
          const isSaved = await redisClient.set(
            cacheKey,
            targetResponse?.data,
            ttl,
          );
          if (isSaved)
            console.log(
              `Data cached for datahub data by id ${datahubId} with TTL ${
                ttl === 0 ? "unlimited" : ttl + "s"
              }`,
            );
        } catch (cacheError) {
          console.warn("Cache write error:", cacheError);
        }
      }

      // Return the response from the target API
      resolve(targetResponse?.data);
    } catch (err) {
      reject({
        message:
          err?.message ||
          err?.errorDescription ||
          "Fatal error: Unexpected error occurred and service is unable to complete the request.",
      });
    }
  });
};

// Describe the inbound connection or body, not the request. The body is
// re-serialised and the target host differs, so forwarding these would break
// the call (wrong host, wrong length, double encoding).
const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "proxy-authorization",
  "proxy-connection",
  "accept-encoding",
  "expect",
]);

// Headers that carry who the caller is, or where they came from, rather than
// anything the destination API needs: session cookies for this service's own
// origin and the forwarding chain added by our load balancer.
const CALLER_IDENTITY_HEADERS = new Set([
  "cookie",
  "cookie2",
  "origin",
  "referer",
  "forwarded",
  "via",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "x-client-ip",
  "x-original-forwarded-for",
  "true-client-ip",
  "cf-connecting-ip",
]);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

// True when fullUrl has the same scheme, host, port and credentials as the
// configured target, and its path is the target path or below it.
const staysWithinTarget = (targetUrl, fullUrl) => {
  let base;
  try {
    base = new URL(targetUrl);
  } catch {
    return false;
  }
  const full = new URL(fullUrl);
  const basePath = base.pathname.replace(/\/$/, "");

  return (
    full.origin === base.origin &&
    full.username === base.username &&
    full.password === base.password &&
    (full.pathname === basePath || full.pathname.startsWith(`${basePath}/`))
  );
};

// Outbound policy for the datahub-configured destination. Returns an error
// message, or null when the URL may be called.
//  - Plain http is allowed by default. Set AMOEBA_ALLOW_INSECURE_TARGETS=false
//    to require https (loopback stays allowed), so a Wrike token is never sent
//    in clear text.
//  - AMOEBA_ALLOWED_TARGET_HOSTS (comma separated, "host" or "*.suffix"), when
//    set, restricts destinations to those hosts. Unset means no host
//    restriction, so existing deployments keep working until it is configured.
const checkTargetPolicy = (fullTargetUrl) => {
  const url = new URL(fullTargetUrl);
  const host = url.hostname.toLowerCase();

  if (url.protocol !== "https:") {
    const insecureAllowed =
      url.protocol === "http:" &&
      (LOCAL_HOSTS.has(host) ||
        process.env.AMOEBA_ALLOW_INSECURE_TARGETS !== "false");
    if (!insecureAllowed)
      return "Target URL must use https";
  }

  const allowed = (process.env.AMOEBA_ALLOWED_TARGET_HOSTS || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (allowed.length) {
    const isAllowed = allowed.some((entry) =>
      entry.startsWith("*.")
        ? host.endsWith(entry.slice(1))
        : host === entry,
    );
    if (!isAllowed) return `Target host '${host}' is not an allowed destination`;
  }

  return null;
};

const getDatahubIdForEnvironment = (environmentName, idKey, envVarKey) => {
  if (!environmentName) {
    return process.env[envVarKey];
  }
  const cred = getCachedWrikeCredentials(environmentName);
  if (cred && cred[idKey]) {
    return cred[idKey];
  }
  return process.env[envVarKey];
};

// HTML entity decoder function using browser-like approach
const decodeHtmlEntities = (text) => {
  // For Node.js, we can use a simple but comprehensive entity map
  const entityMap = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#x27;": "'",
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
    "&copy;": "©",
    "&reg;": "®",
    "&trade;": "™",
  };

  return text.replace(/&[#\w]+;/g, (entity) => {
    return entityMap[entity] || entity;
  });
};

// Function to convert ISO 8601 duration to seconds
const parseDurationToSeconds = (isoDuration) => {
  if (!isoDuration || typeof isoDuration !== "string") {
    return null;
  }

  // Validate basic ISO 8601 duration format (must start with P)
  if (!isoDuration.startsWith("P")) {
    return null;
  }

  // Remove 'P' prefix and split on 'T' to separate date and time parts
  const duration = isoDuration.replace(/^P/, "");
  const [datePart = "", timePart = ""] = duration.split("T");

  let totalSeconds = 0;

  // Parse date part (years, months, days) - only if no T separator
  if (datePart && !duration.includes("T")) {
    const yearMatch = datePart.match(/^(\d+)Y$/);
    const monthMatch = datePart.match(/^(\d+)M$/);
    const dayMatch = datePart.match(/^(\d+)D$/);

    if (yearMatch) totalSeconds += parseInt(yearMatch[1]) * 365 * 24 * 60 * 60;
    else if (monthMatch)
      totalSeconds += parseInt(monthMatch[1]) * 30 * 24 * 60 * 60;
    // Approximate
    else if (dayMatch) totalSeconds += parseInt(dayMatch[1]) * 24 * 60 * 60;
    else return null; // Invalid format
  }
  // Parse combined date and time parts
  else if (duration.includes("T")) {
    // Parse date part (before T)
    if (datePart) {
      const yearMatch = datePart.match(/(\d+)Y/);
      const monthMatch = datePart.match(/(\d+)M/);
      const dayMatch = datePart.match(/(\d+)D/);

      if (yearMatch)
        totalSeconds += parseInt(yearMatch[1]) * 365 * 24 * 60 * 60;
      if (monthMatch)
        totalSeconds += parseInt(monthMatch[1]) * 30 * 24 * 60 * 60;
      if (dayMatch) totalSeconds += parseInt(dayMatch[1]) * 24 * 60 * 60;
    }

    // Parse time part (after T)
    if (timePart) {
      const hourMatch = timePart.match(/(\d+)H/);
      const minuteMatch = timePart.match(/(\d+)M/);
      const secondMatch = timePart.match(/(\d+(?:\.\d+)?)S/);

      if (hourMatch) totalSeconds += parseInt(hourMatch[1]) * 60 * 60;
      if (minuteMatch) totalSeconds += parseInt(minuteMatch[1]) * 60;
      if (secondMatch) totalSeconds += parseFloat(secondMatch[1]);
    }
  } else {
    // Invalid: has neither pure date component nor T separator
    return null;
  }

  return totalSeconds > 0 ? totalSeconds : null;
};
