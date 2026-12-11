// @covers cli/src/generate-frontend.js
// Integration tests for the generic record tabs generate-frontend.js injects
// into the DetailView customTabs: AttachmentsTab (`windowConfig.attachments`,
// with its `layoutType` gate) and CustomFieldsTab (`windowConfig.customFields`,
// ETP-6590), validating the JSX output of generatePageComponent.

import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { generatePageComponent } from '../src/generate-frontend.js';

// ---------------------------------------------------------------------------
// Fixture: a minimal master-detail contract. Header entity declares
// `tableName` (required by the attachments integration) and the window-level
// config (`frontendContract.window`) is what feeds windowConfig in the
// generator.
// ---------------------------------------------------------------------------

function buildContract({ layoutType = 'default', attachments, customFields } = {}) {
  const windowCfg = {
    id: '143',
    name: 'Test Window',
    primaryEntity: 'header',
    category: 'sales',
  };
  if (layoutType !== 'default') windowCfg.layoutType = layoutType;
  if (attachments !== undefined) windowCfg.attachments = attachments;
  if (customFields !== undefined) windowCfg.customFields = customFields;

  return {
    apiPrediction: {
      specName: 'test-window',
      window: { category: 'sales' },
    },
    frontendContract: {
      window: windowCfg,
      entities: {
        header: {
          tableName: 'C_Test',
          fields: [
            { name: 'documentNo', column: 'DocumentNo', type: 'string', tsType: 'string', visibility: 'readOnly', required: true, grid: true, form: true },
            { name: 'docStatus', column: 'DocStatus', type: 'string', tsType: 'string', visibility: 'readOnly', required: true, grid: true, form: true },
          ],
          searchableFields: ['documentNo'],
          computedFields: [],
        },
        detail: {
          tableName: 'C_TestLine',
          fields: [
            { name: 'item', column: 'Item', type: 'string', tsType: 'string', visibility: 'editable', required: true, grid: true, form: true },
          ],
          searchableFields: [],
          computedFields: [],
        },
      },
    },
    backendContract: { processEndpoints: [] },
  };
}

// ---------------------------------------------------------------------------
// 1. Default behaviour — no `window.attachments` override, layoutType=default.
// ---------------------------------------------------------------------------

describe('generate-frontend attachments integration', () => {
  it('emits the AttachmentsTab import and customTabs entry by default', () => {
    const contract = buildContract();
    const code = generatePageComponent('header', 'detail', contract);

    // Import is added.
    assert.match(code, /import \{ AttachmentsTab \} from '@\/components\/attachments';/);
    // customTabs accumulator contains the attachments tab.
    assert.match(code, /key: 'attachments'/);
    assert.match(code, /labelKey: 'attachments'/);
    assert.match(code, /Component: AttachmentsTab/);
    assert.match(code, /placement: 'tab'/);
    // Header tableName is plumbed through.
    assert.match(code, /tableName:\s*"C_Test"/);
    // Default config is an empty object when no opts are provided.
    assert.match(code, /config:\s*\{\}/);
  });

  // -------------------------------------------------------------------------
  // 2. Opt-out via `window.attachments: false`.
  // -------------------------------------------------------------------------

  it('omits AttachmentsTab when window.attachments is false', () => {
    const contract = buildContract({ attachments: false });
    const code = generatePageComponent('header', 'detail', contract);

    assert.ok(!code.includes("import { AttachmentsTab }"), 'should NOT import AttachmentsTab');
    assert.ok(!code.includes("Component: AttachmentsTab"), 'should NOT register the tab');
  });

  // -------------------------------------------------------------------------
  // 3. Opt-out via `{ enabled: false }` object.
  // -------------------------------------------------------------------------

  it('omits AttachmentsTab when window.attachments.enabled is false', () => {
    const contract = buildContract({ attachments: { enabled: false } });
    const code = generatePageComponent('header', 'detail', contract);

    assert.ok(!code.includes("import { AttachmentsTab }"));
    assert.ok(!code.includes("Component: AttachmentsTab"));
  });

  // -------------------------------------------------------------------------
  // 4. layoutType gate — non-default layouts block the tab unless explicitly
  //    opted in via window.attachments in decisions.json.
  // -------------------------------------------------------------------------

  it('does not emit AttachmentsTab on non-default layouts without explicit opt-in', () => {
    // No attachments key → auto-disabled for non-default layouts.
    const contract = buildContract({ layoutType: 'kanban' });
    const code = generatePageComponent('header', 'detail', contract);

    assert.ok(!code.includes("import { AttachmentsTab }"), 'kanban without opt-in must not import AttachmentsTab');
    assert.ok(!code.includes("Component: AttachmentsTab"), 'kanban without opt-in must not register the tab');
  });

  it('emits AttachmentsTab on non-default layouts when explicitly opted in', () => {
    // Explicit window.attachments: true enables the tab even on gallery/kanban layouts.
    const contract = buildContract({ layoutType: 'kanban', attachments: true });
    const code = generatePageComponent('header', 'detail', contract);

    assert.match(code, /import \{ AttachmentsTab \}/, 'kanban with explicit opt-in must import AttachmentsTab');
    assert.match(code, /Component: AttachmentsTab/, 'kanban with explicit opt-in must register the tab');
  });

  // -------------------------------------------------------------------------
  // 5. Custom options are forwarded as a JSON literal.
  // -------------------------------------------------------------------------

  it('forwards window.attachments options as a JSON config literal', () => {
    const contract = buildContract({
      attachments: { enabled: true, maxSizeMB: 25 },
    });
    const code = generatePageComponent('header', 'detail', contract);

    assert.match(code, /import \{ AttachmentsTab \}/);
    // The exact stringified options object is embedded in the JSX.
    assert.match(code, /config:\s*\{"enabled":true,"maxSizeMB":25\}/);
  });

  // -------------------------------------------------------------------------
  // 6. Safety: when the header entity has no tableName, the tab is disabled
  // even if the user enabled it explicitly. This protects the runtime against
  // building broken endpoints.
  // -------------------------------------------------------------------------

  it('disables AttachmentsTab when the header entity has no tableName', () => {
    const contract = buildContract();
    // Strip the tableName from the contract before generation.
    delete contract.frontendContract.entities.header.tableName;

    const code = generatePageComponent('header', 'detail', contract);
    assert.ok(!code.includes("import { AttachmentsTab }"), 'should NOT import without tableName');
    assert.ok(!code.includes("Component: AttachmentsTab"), 'should NOT register without tableName');
  });
});

// ---------------------------------------------------------------------------
// CustomFieldsTab (ETP-6590) — OFF by default on every layout; only an
// explicit `true` or an options object turns it on.
// ---------------------------------------------------------------------------

describe('generate-frontend customFields integration (ETP-6590)', () => {
  const IMPORT = "import { CustomFieldsTab } from '@/components/custom-fields';";

  it('does not emit CustomFieldsTab by default (default layout, no key)', () => {
    const code = generatePageComponent('header', 'detail', buildContract());
    assert.ok(!code.includes(IMPORT), 'must NOT import CustomFieldsTab by default');
    assert.ok(!code.includes('Component: CustomFieldsTab'), 'must NOT register the tab by default');
    assert.ok(!code.includes("key: 'customFields'"));
  });

  it('does not emit CustomFieldsTab by default on non-default layouts either', () => {
    const code = generatePageComponent('header', 'detail', buildContract({ layoutType: 'kanban' }));
    assert.ok(!code.includes('Component: CustomFieldsTab'));
  });

  it('emits the import and the tab item when window.customFields is true', () => {
    const code = generatePageComponent('header', 'detail', buildContract({ customFields: true }));
    assert.ok(code.includes(IMPORT), 'must import CustomFieldsTab');
    assert.match(
      code,
      /\{ key: 'customFields', labelKey: 'customFields', Component: CustomFieldsTab, placement: 'tab', visibleWhenCapability: 'customFields', props: \{ spec: "test-window", tableName: "C_Test", config: \{\} \} \}/,
    );
    // Attachments stay independent: still auto-enabled on the default layout.
    assert.match(code, /Component: AttachmentsTab/);
  });

  it('emits tabOrder from an options object and strips it from the forwarded config', () => {
    const code = generatePageComponent('header', 'detail', buildContract({ customFields: { tabOrder: 7, foo: 'bar' } }));
    assert.match(code, /Component: CustomFieldsTab, placement: 'tab', visibleWhenCapability: 'customFields', tabOrder: 7, props:/);
    assert.match(code, /config: \{"foo":"bar"\} \} \}/);
    assert.doesNotMatch(code, /"tabOrder":7/);
  });

  it('omits CustomFieldsTab when window.customFields is false or { enabled: false }', () => {
    for (const customFields of [false, { enabled: false, tabOrder: 2 }]) {
      const code = generatePageComponent('header', 'detail', buildContract({ customFields }));
      assert.ok(!code.includes(IMPORT), `must NOT import for ${JSON.stringify(customFields)}`);
      assert.ok(!code.includes('Component: CustomFieldsTab'), `must NOT register for ${JSON.stringify(customFields)}`);
    }
  });

  it('disables CustomFieldsTab with a warning when the header entity has no tableName', (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const contract = buildContract({ customFields: true });
    delete contract.frontendContract.entities.header.tableName;
    const code = generatePageComponent('header', 'detail', contract);
    assert.ok(!code.includes(IMPORT));
    assert.ok(!code.includes('Component: CustomFieldsTab'));
    assert.ok(
      warn.mock.calls.some(c => String(c.arguments[0]).includes('CustomFieldsTab disabled for "header"')),
      'must warn that the tab was disabled',
    );
  });

  it('honors an explicit opt-in on a non-default layout that still renders a DetailView', () => {
    const code = generatePageComponent('header', 'detail', buildContract({ layoutType: 'kanban', customFields: true }));
    assert.match(code, /Component: CustomFieldsTab/);
  });
});
