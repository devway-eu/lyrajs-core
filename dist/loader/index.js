import { ProjectModuleLoader } from "./UserModuleLoader.js";
export { Lyra } from "./configLoader.js";
/**
 * Lazy loading module system
 * Prevents circular dependencies by loading User, UserRepository, and AppFixtures on-demand
 * Provides both async and deprecated sync access patterns
 */
// Lazy loading to avoid circular dependencies
let _AppFixtures = null;
let _User = null;
let _userRepository = null;
let _loading = null;
/**
 * Loads AppFixtures, User and UserRepository once; every caller waits for the same load (a caller arriving while it
 * ran used to get nothing: the first authenticated requests after startup were treated as anonymous)
 * @private
 */
function ensureLoaded() {
    _loading !== null && _loading !== void 0 ? _loading : (_loading = (async () => {
        try {
            _AppFixtures = await ProjectModuleLoader.loadProjectFixtures();
        }
        catch (_a) {
            _AppFixtures = undefined;
        }
        try {
            _User = await ProjectModuleLoader.loadProjectEntity('User');
        }
        catch (_b) {
            _User = undefined;
        }
        try {
            _userRepository = await ProjectModuleLoader.loadProjectRepository('UserRepository');
        }
        catch (_c) {
            _userRepository = undefined;
        }
    })());
    return _loading;
}
export const getAppFixtures = async () => {
    await ensureLoaded();
    return _AppFixtures;
};
/**
 * Asynchronously retrieves the User entity module
 * Triggers lazy loading if not already loaded
 * @returns {Promise<any>} - User entity or undefined
 * @example
 * const User = await getUser()
 */
export const getUser = async () => {
    await ensureLoaded();
    return _User;
};
/**
 * Asynchronously retrieves the UserRepository module
 * Triggers lazy loading if not already loaded
 * @returns {Promise<any>} - UserRepository or undefined
 * @example
 * const userRepo = await getUserRepository()
 */
export const getUserRepository = async () => {
    await ensureLoaded();
    return _userRepository;
};
/**
 * @deprecated Use getAppFixtures() instead
 * Synchronous export for backward compatibility
 * Initially undefined, populated asynchronously after module initialization
 */
export let AppFixtures = undefined;
/**
 * @deprecated Use getUser() instead
 * Synchronous export for backward compatibility
 * Initially undefined, populated asynchronously after module initialization
 */
export let User = undefined;
/**
 * @deprecated Use getUserRepository() instead
 * Synchronous export for backward compatibility
 * Initially undefined, populated asynchronously after module initialization
 */
export let userRepository = undefined;
// Load asynchronously after module initialization
setTimeout(async () => {
    await ensureLoaded();
    AppFixtures = _AppFixtures;
    User = _User;
    userRepository = _userRepository;
}, 0);
//# sourceMappingURL=index.js.map