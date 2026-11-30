import { defineTool } from '../../modules/agent-door/index.ts'

export const setupStatus = defineTool({
  name: 'nectar.setup.status',
  title: 'Nectar setup status',
  description: 'Read which native setup steps are complete.',
  scope: 'setup:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['NEC-01'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      ownerConfirmed: { type: 'boolean' },
      billingIdentityConfigured: { type: 'boolean' },
      taxPolicyReviewed: { type: 'boolean' },
    },
    required: ['ownerConfirmed', 'billingIdentityConfigured', 'taxPolicyReviewed'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, { db }) {
    const state = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM oa_first_run WHERE singleton=1) AS ownerConfirmed,
      EXISTS(SELECT 1 FROM nc_business WHERE singleton=1) AS billingIdentityConfigured,
      EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND tax_mode<>'undeclared' AND tax_reviewed_at IS NOT NULL) AS taxPolicyReviewed
    `).first<Record<string, number>>()
    return { result: {
      ownerConfirmed: state?.ownerConfirmed === 1,
      billingIdentityConfigured: state?.billingIdentityConfigured === 1,
      taxPolicyReviewed: state?.taxPolicyReviewed === 1,
    } }
  },
})
