export interface ConfigFile {
    name: string;
    fullPath: string;
}
export type DbConfigKey = "host" | "port" | "user" | "password" | "name" | "entity_dir" | "pool_size" | "socket_path" | "ssl" | "allow_public_key_retrieval";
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
    /** The server's Unix socket (same machine): host and port unused; MySQL 8 auth works without TLS through it */
    socket_path?: string;
    /** TLS: true, or { ca: PEM file path, reject_unauthorized }; "true" / "false" from the env */
    ssl?: boolean | string | {
        ca?: string;
        reject_unauthorized?: boolean | string;
    };
    /** Fetch MySQL 8's RSA public key over a plain connection (default false; mysql2 refuses it since 3.26) */
    allow_public_key_retrieval?: boolean | string;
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
