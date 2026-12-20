import { ensureAggregateStructure, normalizePascalName, selectContext, selectAggregate, SHARED_CONTEXT } from '../../utils/architecture.js';
import { generateContext } from '../context/generateContext.js';
import { ensureDomainScaffold } from '../domain/DomainStructure.js';

export const generateAggregate = async (input?: string, options: { context?: string } = {}) => {
	const raw = options.context ?? (await selectContext());
	if (!raw) return;
	const context = normalizePascalName(raw);
	if (context === SHARED_CONTEXT) throw new Error('SharedKernel cannot contain aggregates.');
	const selected = input ?? (await selectAggregate(context));
	if (!selected) return;
	const aggregate = normalizePascalName(selected);
	await generateContext(context);
	await ensureAggregateStructure(context, aggregate);
	await ensureDomainScaffold(context, aggregate);
};
