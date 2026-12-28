import 'reflect-metadata';
import { Container, Service } from '../server/index.js';
import { Repository as RepositoryBase } from "../orm/index.js";
import { logger } from '../logger/index.js';
/**
 * DIContainer
 * Holds the services and repositories (and registered instances: mailer, logger, third-party libraries) and injects
 * them as properties (`this.userService`, `this.mailer`) into services, repositories, controllers and jobs.
 * Injection never hides a member the target already has: a method, or an own field whose value isn't undefined (a
 * field declared only for typing, `mailer!: Mailer`, is filled). A kept member is warned once per class and name.
 */
export class DIContainer extends Container {
    constructor() {
        super(...arguments);
        this.instances = new Map();
        this.services = new Map();
        this.repositories = new Map();
    }
    /**
     * Registers a class (one instance, created now)
     * @param ClassType - Class to register
     * @param type - 'service' or 'repository'; by default from its metadata, else 'repository' when it extends
     *   Repository, 'service' otherwise
     */
    register(ClassType, type) {
        var _a;
        const resolvedType = (_a = type !== null && type !== void 0 ? type : Reflect.getMetadata('injectableType', ClassType)) !== null && _a !== void 0 ? _a : (this.extendsClass(ClassType, RepositoryBase) ? 'repository' : 'service');
        const instance = this.resolve(ClassType, true);
        const propertyName = DIContainer.propertyNameOf(ClassType);
        if (resolvedType === 'repository') {
            this.repositories.set(propertyName, instance);
        }
        else {
            this.services.set(propertyName, instance);
        }
        this[propertyName] = instance;
    }
    /** Property name a class is injected as: UserService → userService */
    static propertyNameOf(ClassType) {
        return ClassType.name.charAt(0).toLowerCase() + ClassType.name.slice(1);
    }
    injectAll() {
        this.services.forEach((instance) => {
            if (instance && this.extendsClass(instance.constructor, Service)) {
                this.injectDependencies(instance);
            }
        });
        this.repositories.forEach((instance) => {
            if (instance && this.extendsClass(instance.constructor, RepositoryBase)) {
                this.injectDependencies(instance);
            }
        });
    }
    injectDependencies(instance) {
        this.services.forEach((serviceInstance, propertyName) => this.injectOne(instance, propertyName, serviceInstance));
        this.repositories.forEach((repositoryInstance, propertyName) => this.injectOne(instance, propertyName, repositoryInstance));
    }
    /**
     * Injects one dependency, unless the target already has that member
     * - own property: injected when its value is undefined (declared only for typing, e.g. under
     *   useDefineForClassFields); kept when it has a value or an accessor; already injected (non-configurable): skipped
     * - inherited member (a method, a getter): kept
     */
    injectOne(target, name, value) {
        const own = Object.getOwnPropertyDescriptor(target, name);
        if (own) {
            if (!own.configurable)
                return; // injected before
            if (own.get || own.set || own.value !== undefined) {
                this.warnKept(target, name);
                return;
            }
        }
        else if (name in target) {
            this.warnKept(target, name);
            return;
        }
        Object.defineProperty(target, name, {
            value,
            writable: false,
            enumerable: false,
            configurable: false
        });
    }
    warnKept(target, name) {
        var _a;
        const className = ((_a = target === null || target === void 0 ? void 0 : target.constructor) === null || _a === void 0 ? void 0 : _a.name) || 'object';
        const key = `${className}.${name}`;
        if (DIContainer.warnedKept.has(key))
            return;
        DIContainer.warnedKept.add(key);
        logger.warn(`DI: ${className}.${name} already exists (a method or a field with a value): kept, "${name}" not injected into it. ` +
            `Rename the member, or register the injectable under another name.`);
    }
    registerInstance(name, instance, type = 'service') {
        if (type === 'service') {
            this.services.set(name, instance);
        }
        else {
            this.repositories.set(name, instance);
        }
        this[name] = instance;
    }
    /** Tells whether a name is registered (service, repository or instance) */
    has(name) {
        return this.services.has(name) || this.repositories.has(name);
    }
    /** The registered service, repository or instance of that name, or undefined */
    get(name) {
        return this.services.has(name) ? this.services.get(name) : this.repositories.get(name);
    }
    /**
     * The instance of a class: the registered one, or a new one (with @Inject properties for injectable classes)
     * @param ClassType - Class
     * @param injectable - Treat it as injectable even without @Injectable (discovered and registered classes)
     */
    resolve(ClassType, injectable = false) {
        if (this.instances.has(ClassType)) {
            return this.instances.get(ClassType);
        }
        const isInjectable = injectable || Reflect.getMetadata('injectable', ClassType);
        if (!isInjectable) {
            return new ClassType();
        }
        const instance = new ClassType();
        const injections = Reflect.getMetadata('injections', ClassType) || [];
        injections.forEach(({ propertyKey, type }) => {
            if (type) {
                const dependency = this.resolve(type);
                instance[propertyKey] = dependency;
            }
        });
        this.instances.set(ClassType, instance);
        return instance;
    }
    injectIntoController(controller) {
        this.injectDependencies(controller);
    }
    extendsClass(ClassType, BaseClass) {
        return !!ClassType && ClassType.prototype instanceof BaseClass;
    }
}
DIContainer.warnedKept = new Set();
//# sourceMappingURL=DIContainer.js.map