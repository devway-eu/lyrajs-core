import 'reflect-metadata';
import { Container, Service } from '@/core/server';
import { Repository as RepositoryBase } from "@/core/orm";
import { logger } from '@/core/logger';

export type InjectableType = 'service' | 'repository';

/**
 * DIContainer
 * Holds the services and repositories (and registered instances: mailer, logger, third-party libraries) and injects
 * them as properties (`this.userService`, `this.mailer`) into services, repositories, controllers and jobs.
 * Injection never hides a member the target already has: a method, or an own field whose value isn't undefined (a
 * field declared only for typing, `mailer!: Mailer`, is filled). A kept member is warned once per class and name.
 */
export class DIContainer extends Container {
    private instances = new Map<any, any>();
    private services = new Map<string, any>();
    private repositories = new Map<string, any>();
    private static warnedKept = new Set<string>();

    /**
     * Registers a class (one instance, created now)
     * @param ClassType - Class to register
     * @param type - 'service' or 'repository'; by default from its metadata, else 'repository' when it extends
     *   Repository, 'service' otherwise
     */
    register<T>(ClassType: new (...args: any[]) => T, type?: InjectableType): void {
        const resolvedType: InjectableType =
            type ??
            Reflect.getMetadata('injectableType', ClassType) ??
            (this.extendsClass(ClassType, RepositoryBase) ? 'repository' : 'service');
        const instance = this.resolve(ClassType, true);

        const propertyName = DIContainer.propertyNameOf(ClassType);

        if (resolvedType === 'repository') {
            this.repositories.set(propertyName, instance);
        } else {
            this.services.set(propertyName, instance);
        }
        (this as any)[propertyName] = instance;
    }

    /** Property name a class is injected as: UserService → userService */
    static propertyNameOf(ClassType: { name: string }): string {
        return ClassType.name.charAt(0).toLowerCase() + ClassType.name.slice(1);
    }

    injectAll(): void {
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

    private injectDependencies(instance: any): void {
        this.services.forEach((serviceInstance, propertyName) => this.injectOne(instance, propertyName, serviceInstance));
        this.repositories.forEach((repositoryInstance, propertyName) => this.injectOne(instance, propertyName, repositoryInstance));
    }

    /**
     * Injects one dependency, unless the target already has that member
     * - own property: injected when its value is undefined (declared only for typing, e.g. under
     *   useDefineForClassFields); kept when it has a value or an accessor; already injected (non-configurable): skipped
     * - inherited member (a method, a getter): kept
     */
    private injectOne(target: any, name: string, value: any): void {
        const own = Object.getOwnPropertyDescriptor(target, name);
        if (own) {
            if (!own.configurable) return; // injected before
            if (own.get || own.set || own.value !== undefined) {
                this.warnKept(target, name);
                return;
            }
        } else if (name in target) {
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

    private warnKept(target: any, name: string): void {
        const className = target?.constructor?.name || 'object';
        const key = `${className}.${name}`;
        if (DIContainer.warnedKept.has(key)) return;
        DIContainer.warnedKept.add(key);
        logger.warn(
            `DI: ${className}.${name} already exists (a method or a field with a value): kept, "${name}" not injected into it. ` +
            `Rename the member, or register the injectable under another name.`
        );
    }

    registerInstance(name: string, instance: any, type: InjectableType = 'service'): void {
        if (type === 'service') {
            this.services.set(name, instance);
        } else {
            this.repositories.set(name, instance);
        }
        (this as any)[name] = instance;
    }

    /** Tells whether a name is registered (service, repository or instance) */
    has(name: string): boolean {
        return this.services.has(name) || this.repositories.has(name);
    }

    /** The registered service, repository or instance of that name, or undefined */
    get(name: string): any {
        return this.services.has(name) ? this.services.get(name) : this.repositories.get(name);
    }

    /**
     * The instance of a class: the registered one, or a new one (with @Inject properties for injectable classes)
     * @param ClassType - Class
     * @param injectable - Treat it as injectable even without @Injectable (discovered and registered classes)
     */
    resolve<T>(ClassType: new (...args: any[]) => T, injectable: boolean = false): T {
        if (this.instances.has(ClassType)) {
            return this.instances.get(ClassType);
        }

        const isInjectable = injectable || Reflect.getMetadata('injectable', ClassType);
        if (!isInjectable) {
            return new ClassType();
        }

        const instance = new ClassType();

        const injections = Reflect.getMetadata('injections', ClassType) || [];
        injections.forEach(({ propertyKey, type }: any) => {
            if (type) {
                const dependency = this.resolve(type);
                (instance as any)[propertyKey] = dependency;
            }
        });

        this.instances.set(ClassType, instance);

        return instance;
    }

    injectIntoController(controller: any): void {
        this.injectDependencies(controller);
    }

    extendsClass(ClassType: any, BaseClass: any): boolean {
        return !!ClassType && ClassType.prototype instanceof BaseClass;
    }
}
