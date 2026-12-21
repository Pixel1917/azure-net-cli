export interface OpenApiSource {
	source: string;
	datasource?: string;
	tokenEnv?: string;
	response?: { data: string };
	operations?: Record<string, { name?: string; responseSchema?: string }>;
}
export interface OpenApiConfig {
	sources: Record<string, OpenApiSource>;
}
export const defineOpenApiConfig = <T extends OpenApiConfig>(config: T): T => config;
