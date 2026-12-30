const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const getDemoReadOnlyUsernames = () =>
  new Set(
    String(process.env.DEMO_READONLY_USERNAMES || "demo")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
  );

const isDemoReadOnlyUser = (user) => {
  if (!user || !user.username) {
    return false;
  }

  return getDemoReadOnlyUsernames().has(String(user.username).trim().toLowerCase());
};

const isMutatingMethod = (method) =>
  MUTATING_METHODS.has(String(method || "").toUpperCase());

module.exports = {
  getDemoReadOnlyUsernames,
  isDemoReadOnlyUser,
  isMutatingMethod,
};
