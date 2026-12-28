import 'reflect-metadata';
import { Container } from '../server/index.js';
export type InjectableType = 'service' | 'repository';
/**
 * DIContainer
 * Holds the services and repositories (and registered instances: mailer, logger, third-party libraries) and injects
 * them as properties (`this.userService`, `this.mailer`) into services, repositories, controllers and jobs.
 * Injection never hides a member the target already has: a method, or an own field whose value isn't undefined (a
 * field declared only for typing, `mailer!: Mailer`, is filled). A kept member is warned once per class and name.
 */
export declare class DIContainer extends Container {
    private instances;
    private services;
    private repositories;
    private static warnedKept;
    /**
     * Registers a class (one instance, created now)
     * @param ClassType - Class to register
     * @param type - 'service' or 'repository'; by default from its metadata, else 'repository' when it extends
     *   Repository, 'service' otherwise
     */
    register<T>(ClassType: new (...args: any[]) => T, type?: InjectableType): void;
    /** Property name a class is injected as: UserService → userService */
    static propertyNameOf(ClassType: {
        name: string;
    }): string;
    injectAll(): void;
    private injectDependencies;
    /**
     * Injects one dependency, unless the target already has that member
     * - own property: injected when its value is undefined (declared only for typing, e.g. under
     *   useDefineForClassFields); kept when it has a value or an accessor; already injected (non-configurable): skipped
     * - inherited member (a method, a getter): kept
     */
    private injectOne;
    private warnKept;
    registerInstance(name: string, instance: any, type?: InjectableType): void;
    /** Tells whether a name is registered (service, repository or instance) */
    has(name: string): boolean;
    /** The registered service, repository or instance of that name, or undefined */
    get(name: string): any;
    /**
     * The instance of a class: the registered one, or a new one (with @Inject properties for injectable classes)
     * @param ClassType - Class
     * @param injectable - Treat it as injectable even without @Injectable (discovered and registered classes)
     */
    resolve<T>(ClassType: new (...args: any[]) => T, injectable?: boolean): T;
    injectIntoController(controller: any): void;
    extendsClass(ClassType: any, BaseClass: any): boolean;
}
