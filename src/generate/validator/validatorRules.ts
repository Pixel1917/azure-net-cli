import path from 'node:path';
import ts from 'typescript';

/** Resolve domain declarations through their barrel, including inherited and mapped DTO fields. */
export function validatorRules(
	typeName: string,
	domainDirectory: string,
	imports: string[],
	valueImports = new Set<string>(),
	moduleName = './index.js',
	constraints?: Record<string, string[]>
): string {
	const file = path.join(domainDirectory, '__AzureValidatorInput.ts');
	const text = `${imports.length ? `import type { ${imports.join(', ')} } from '${moduleName}';` : ''}\ntype Input = ${typeName};`;
	const options: ts.CompilerOptions = {
		strict: true,
		target: ts.ScriptTarget.ESNext,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		skipLibCheck: true
	};
	const host = ts.createCompilerHost(options);
	const original = host.getSourceFile.bind(host);
	host.getSourceFile = (name, language, onError, shouldCreate) =>
		name === file ? ts.createSourceFile(file, text, options.target!, true) : original(name, language, onError, shouldCreate);
	const program = ts.createProgram([file], options, host);
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(file)!;
	const declaration = source.statements.find(ts.isTypeAliasDeclaration)!;
	const input = checker.getTypeFromTypeNode(declaration.type);
	const active = new Set<ts.Type>();
	const shape = (type: ts.Type): string => {
		if (active.has(type)) throw new Error(`Recursive DTO ${typeName}: provide a lazy validator manually.`);
		active.add(type);
		try {
			return (
				'{\n' +
				checker
					.getPropertiesOfType(type)
					.map((property) => {
						const location = property.valueDeclaration ?? property.declarations?.[0];
						if (!location) throw new Error(`Cannot resolve ${typeName}.${property.name}`);
						const extra = constraints?.[type.getSymbol()?.name + '.' + property.name];
						return `${JSON.stringify(property.name)}: ${rules(checker.getTypeOfSymbolAtLocation(property, location), Boolean(property.flags & ts.SymbolFlags.Optional), extra)}`;
					})
					.join(',\n') +
				'\n}'
			);
		} finally {
			active.delete(type);
		}
	};
	const rules = (type: ts.Type, optional = false, extra?: string[]): string => {
		const originalParts = type.isUnion() ? type.types : [type];
		const nullable = originalParts.some((part) => part.flags & ts.TypeFlags.Null);
		const absent = optional || originalParts.some((part) => part.flags & ts.TypeFlags.Undefined);
		const parts = originalParts.filter((part) => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
		const calls: string[] = [];
		if (absent) calls.push('r.optional()');
		if (nullable && parts.length) calls.push('r.nullable()');
		const scalar = (value: ts.Type): string => {
			if (value.flags & ts.TypeFlags.EnumLiteral) {
				const member = value.symbol?.declarations?.find(ts.isEnumMember);
				if (member && ts.isEnumDeclaration(member.parent)) {
					const enumName = member.parent.name.text;
					valueImports.add(enumName);
					return `r.literal(${enumName}[${JSON.stringify(member.name.getText().replace(/^['"]|['"]$/g, ''))}])`;
				}
			}
			if (value.flags & ts.TypeFlags.Any)
				throw new Error(`Unresolved or any field in ${typeName}. Fix its domain imports before generating validation.`);
			if (value.flags & ts.TypeFlags.Unknown) return 'r.unknown()';
			if (value.flags & ts.TypeFlags.Never) return 'r.never()';
			if (value.flags & ts.TypeFlags.StringLiteral) return `r.literal(${JSON.stringify((value as ts.StringLiteralType).value)})`;
			if (value.flags & ts.TypeFlags.NumberLiteral) return `r.literal(${(value as ts.NumberLiteralType).value})`;
			if (value.flags & ts.TypeFlags.BooleanLiteral) return `r.literal(${checker.typeToString(value)})`;
			if (value.flags & ts.TypeFlags.String) return 'r.string()';
			if (value.flags & ts.TypeFlags.Number) return 'r.number()';
			if (value.flags & ts.TypeFlags.Boolean) return 'r.boolean()';
			if (value.flags & ts.TypeFlags.BigInt) return 'r.bigint()';
			if (checker.isTupleType(value))
				return `r.tuple([${checker
					.getTypeArguments(value as ts.TypeReference)
					.map((item) => rules(item))
					.join(', ')}])`;
			if (checker.isArrayType(value) || value.symbol?.name === 'ReadonlyArray')
				return `r.array(${rules(checker.getTypeArguments(value as ts.TypeReference)[0]!)})`;
			if (value.symbol?.name === 'Date') return 'r.date()';
			if (value.symbol?.name === 'File') return 'r.file()';
			if (value.symbol?.name === 'Blob') return 'r.blob()';
			const index = checker.getIndexTypeOfType(value, ts.IndexKind.String);
			if (index) return `r.record(${rules(index)})`;
			if (value.flags & ts.TypeFlags.Object && !value.getCallSignatures().length) return `r.object(${shape(value)})`;
			throw new Error(`Unsupported field type ${checker.typeToString(value)} in ${typeName}; define its rules manually.`);
		};
		if (!parts.length) calls.push(nullable ? 'r.null()' : 'r.undefined()');
		else if (parts.length === 2 && parts.every((part) => part.flags & ts.TypeFlags.BooleanLiteral)) calls.push('r.boolean()');
		else if (parts.length > 1) calls.push(`r.union([${parts.map((part) => `[${scalar(part)}]`).join(', ')}])`);
		else calls.push(scalar(parts[0]!));
		if (extra) calls.push(...extra);
		return `[${calls.join(', ')}]`;
	};
	if (!(input.flags & ts.TypeFlags.Object)) throw new Error(`Validator requires an object DTO: ${typeName}`);
	return shape(input);
}
