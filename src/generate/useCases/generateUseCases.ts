import path from 'node:path';
import { writeIfNotExists } from '../../utils/fileUtils.js';
import { getDomainTypes } from '../domain/DomainStructure.js';
import { getRepositoryMeta, resolveUseCasesPath, selectRepository, type RepositorySelection } from '../repository/RepositoryNames.js';

export const createUseCasesForRepository = async ({
	contextName,
	domainName,
	repositoryName
}: {
	contextName: string;
	domainName: string;
	repositoryName: string;
}) => {
	const { repositoryInterfaceName: port, useCasesClassName: name } = getRepositoryMeta(repositoryName);
	const matches = (await getDomainTypes(contextName, domainName)).filter((t) => t.layer === 'Ports' && t.name === port);
	if (matches.length !== 1) throw new Error('Expected one repository port: ' + port);
	return writeIfNotExists(
		path.join(resolveUseCasesPath(contextName, domainName), name + '.ts'),
		`import { ClassMirror } from '@azure-net/kit/tools';

import type { ${port} } from '../../Domain/Ports/${matches[0]!.fileName}';

export type I${name} = ${port};

export class ${name} extends ClassMirror.of<${port}>() {}
`
	);
};

export default async function generateUseCases(options: RepositorySelection = {}) {
	const target = await selectRepository(options);
	if (target) await createUseCasesForRepository(target);
}
