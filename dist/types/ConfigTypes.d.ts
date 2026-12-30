export interface ConfigFile {
    name: string;
    fullPath: string;
}
export type DbConfigKey = "host" | "port" | "user" | "password" | "name" | "entity_dir" | "pool_size";
export type DbConfig = {
    host: "localhost";
    port: string | number;
    user: string;
    password: string;
    name: string;
    /** Entity folder, relative to the project (default src/entity): imported once if a raw query needs its JSON columns */
    entity_dir?: string;
    /** Connections the pool may open (default 10; usually "%env(DB_POOL_SIZE)%", so a string) */
    pool_size?: string | number;
};
export type SecurityConfigKey = "jwt" | "access_control" | "role_hierarchy" | "limits";
export type SecurityConfigType = {
    jwt: {
        secret_key: string;
        secret_key_REFRESH: string;
    };
    access_control: ProtectedRouteType[];
    role_hierarchy: Record<string, string[]>;
};
export type ProtectedRouteType = {
    path: string;
    roles: string[];
};
