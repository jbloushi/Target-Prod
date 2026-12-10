import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SettingsPage, { getTabs, EVENT_METRIC_CONFIG } from './SettingsPage';
import SettingsWhatsAppTabV2 from './v2/settings/SettingsWhatsAppTabV2';
import { WhatsAppSettingsWorkspace } from '../components/whatsapp/settings';

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  getTemplates: vi.fn(),
  getRevisions: vi.fn(),
  validateCredentials: vi.fn(),
  previewPolicy: vi.fn(),
  getSystemSettings: vi.fn(),
  apiGet: vi.fn(),
  enqueueSnackbar: vi.fn(),
  refreshUser: vi.fn(),
  user: { id: 'admin-1', role: 'admin', name: 'Ops Admin', addresses: [] },
  langState: { lang: 'en', isRTL: false }
}));

vi.mock('../services/api', () => ({
  default: {
    get: mocks.apiGet
  },
  settingsService: {
    getSystemSettings: mocks.getSystemSettings
  },
  whatsappService: {
    getSettings: mocks.getSettings,
    updateSettings: mocks.updateSettings,
    getTemplates: mocks.getTemplates,
    getRevisions: mocks.getRevisions,
    validateCredentials: mocks.validateCredentials,
    previewPolicy: mocks.previewPolicy
  }
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: mocks.user,
    refreshUser: mocks.refreshUser
  })
}));

vi.mock('../context/LanguageContext', () => ({
  useLanguage: () => ({
    lang: mocks.langState.lang,
    isRTL: mocks.langState.isRTL,
    t: (k) => k
  })
}));

vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: mocks.enqueueSnackbar })
}));

vi.mock('../components/common/PageHeader', () => ({
  default: ({ title }) => <h1>{title}</h1>
}));

vi.mock('../components/admin/RateCardsManager', () => ({
  default: () => <div />
}));

vi.mock('../components/admin/FallbackPricingManager', () => ({
  default: () => <div />
}));

const SAMPLE_TEMPLATES = [
  {
    name: 'shipment_confirmation_2',
    status: 'APPROVED',
    category: 'UTILITY',
    languages: ['en_US'],
    compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
    compatibleEvents: ['shipment_created', 'out_for_delivery', 'delivered'],
    compatibleRoles: ['sender'],
    headerVariables: [
      { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
    ],
    requiredVariables: [
      { index: 1, key: 'invoiceReference', label: 'Invoice Reference', defaultSource: 'shipment.invoiceReference', required: true },
      { index: 2, key: 'shipmentDate', label: 'Creation Date', defaultSource: 'shipment.createdDate', required: true },
      { index: 3, key: 'receiverName', label: 'Receiver Name', defaultSource: 'receiver.name', required: true, forbiddenSourcePrefixes: ['shipper.'] },
      { index: 4, key: 'receiverPhone', label: 'Receiver Phone', defaultSource: 'receiver.phone', required: true, forbiddenSourcePrefixes: ['shipper.'] },
      { index: 5, key: 'trackingUrl', label: 'Tracking URL', defaultSource: 'shipment.publicTrackingLink', required: true }
    ],
    body: {
      en_US: 'Invoice: {{1}}, Date: {{2}}, Receiver: {{3}} ({{4}}), Track: {{5}}'
    },
    buttons: [{ type: 'URL', text: 'Track Order' }],
    allowedVariableSources: [
      'shipment.trackingNumber',
      'shipment.invoiceReference',
      'shipment.createdDate',
      'shipment.publicTrackingLink',
      'receiver.name',
      'receiver.phone',
      'shipper.name'
    ]
  }
];

const SAMPLE_SETTINGS_RESPONSE = {
  success: true,
  version: 3,
  config: {
    version: 3,
    enabled: true,
    provider: 'CHATWOOT',
    fallbackProvider: 'NONE',
    expectedSenderId: 'sender-kw-2',
    expectedSenderPhone: '+96596749435',
    expectedSenderInboxId: '2',
    chatwootBaseUrl: 'https://inbox.mawthook.io',
    chatwootAccountId: '1',
    chatwootInboxId: '2',
    chatwootApiToken: '****1234',
    defaultLanguage: 'en_US',
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '08:00',
    quietHoursTimezone: 'Asia/Kuwait',
    allowDeliveryQuietHours: false,
    retentionDays: 365,
    autoDeleteEnabled: false,
    overdueQueueThresholdMinutes: 15,
    missingReceiptThresholdMinutes: 60
  },
  normalizedRules: [
    {
      category: 'SHIPMENT_LIFECYCLE',
      eventType: 'shipment_created',
      recipientRole: 'sender',
      templateName: 'shipment_confirmation_2',
      language: 'en_US',
      enabled: true,
      allowQuietHoursBypass: false,
      repetitionConfig: { mode: 'ONCE_PER_SHIPMENT' },
      variableMappings: {
        trackingNumber: 'shipment.trackingNumber',
        invoiceReference: 'shipment.invoiceReference',
        shipmentDate: 'shipment.createdDate',
        receiverName: 'receiver.name',
        receiverPhone: 'receiver.phone',
        trackingUrl: 'shipment.publicTrackingLink'
      }
    },
    {
      category: 'SHIPMENT_LIFECYCLE',
      eventType: 'out_for_delivery',
      recipientRole: 'receiver',
      templateName: 'shipment_confirmation_2',
      language: 'en_US',
      enabled: false,
      allowQuietHoursBypass: false,
      repetitionConfig: { mode: 'PER_TRANSITION' }
    }
  ],
  legacyConflicts: [
    {
      canonicalKey: 'shipment_created:sender',
      legacyRoles: ['shipper'],
      resolvedEnabled: false
    }
  ],
  lastCheck: {
    checkedAt: '2026-12-08T10:00:00.000Z',
    version: 3
  }
};

const privilegedTabs = ['fleet', 'ratecards', 'fallback', 'phenix', 'whatsapp', 'notifications', 'routing'];

describe('SettingsPage navigation', () => {
  it('hides operational system settings from client accounts', () => {
    const tabIds = getTabs('en', false).map((tab) => tab.id);
    expect(tabIds).toEqual(['profile', 'addresses', 'api', 'security']);
    expect(tabIds).not.toEqual(expect.arrayContaining(privilegedTabs));
  });

  it('shows operational system settings to the superadmin', () => {
    const tabIds = getTabs('en', true).map((tab) => tab.id);
    expect(tabIds).toEqual(expect.arrayContaining(privilegedTabs));
  });

  it('provides bilingual metric configs for milestone event types', () => {
    ['out_for_delivery', 'delivered', 'on_hold_customs_issue', 'payment_link_ready', 'shipment_created'].forEach((eventType) => {
      const config = EVENT_METRIC_CONFIG[eventType];
      expect(config).toBeDefined();
      expect(config.labelEn).toBeDefined();
      expect(config.labelAr).toBeDefined();
      expect(config.icon).toBeDefined();
    });
  });
});

describe('WhatsApp Settings Workspace (v1 & v2 shared)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.langState = { lang: 'en', isRTL: false };
    mocks.getSystemSettings.mockResolvedValue({});
    mocks.apiGet.mockResolvedValue({ data: { success: true, data: [] } });
    mocks.getSettings.mockResolvedValue(SAMPLE_SETTINGS_RESPONSE);
    mocks.getTemplates.mockResolvedValue({ success: true, templates: SAMPLE_TEMPLATES });
    mocks.getRevisions.mockResolvedValue({
      success: true,
      revisions: [
        {
          id: 'rev-3',
          version: 3,
          changedByName: 'Ops Admin',
          changeSummary: 'Bound Inbox 2 sender',
          createdAt: '2026-12-08T10:00:00.000Z',
          diffJson: { expectedSenderInboxId: { from: '1', to: '2' } }
        }
      ]
    });
    mocks.validateCredentials.mockResolvedValue({
      success: true,
      valid: true,
      checks: [{ provider: 'CHATWOOT', ok: true, message: 'Inbox 2 verified (+96596749435)' }]
    });
    mocks.previewPolicy.mockResolvedValue({
      success: true,
      preview: {
        decision: 'SEND',
        reasonCode: 'RULE_ENABLED',
        reason: 'Rule shipment_created -> sender is enabled.',
        deliveryRecipient: { name: 'Acme Shipper', phoneMasked: '+965***9435', normalizedRole: 'sender' },
        sender: { provider: 'CHATWOOT', senderId: 'sender-kw-2', senderPhoneMasked: '+965***9435', inboxId: '2' },
        template: { name: 'shipment_confirmation_2', language: 'en_US', status: 'APPROVED' },
        renderedPreview: 'Invoice: INV-100, Receiver: Ali (+965***1111)'
      }
    });
  });

  it('shows error state on failed settings load and NEVER renders enabled default rules', async () => {
    mocks.getSettings.mockRejectedValueOnce(new Error('Database unavailable'));

    render(<WhatsAppSettingsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('whatsapp-settings-error')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('whatsapp-settings-workspace')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('shows empty state when API returns zero rules and NEVER falls back to fake defaults', async () => {
    mocks.getSettings.mockResolvedValueOnce({
      ...SAMPLE_SETTINGS_RESPONSE,
      normalizedRules: [],
      rules: [],
      legacyConflicts: []
    });

    render(<WhatsAppSettingsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('whatsapp-settings-workspace')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('wa-subtab-rules'));
    expect(screen.getByTestId('empty-rules-state')).toBeInTheDocument();
    expect(screen.queryByTestId('rule-switch-desktop-shipment_created-sender')).not.toBeInTheDocument();
  });

  it('renders English & Arabic RTL mobile/desktop rule controls with accessible switches and legacy conflicts', async () => {
    mocks.langState = { lang: 'ar', isRTL: true };

    render(<WhatsAppSettingsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('whatsapp-settings-workspace')).toHaveAttribute('dir', 'rtl');
    });

    fireEvent.click(screen.getByTestId('wa-subtab-rules'));

    expect(screen.getByTestId('legacy-conflicts-banner')).toBeInTheDocument();
    expect(screen.getByTestId('shipment-rules-mobile')).toBeInTheDocument();
    expect(screen.getByTestId('shipment-rules-desktop')).toBeInTheDocument();

    const desktopSwitch = screen.getByTestId('rule-switch-desktop-shipment_created-sender');
    expect(desktopSwitch).toHaveAttribute('role', 'switch');
    expect(desktopSwitch).toHaveAttribute('aria-checked', 'true');
    expect(desktopSwitch).toHaveAttribute('aria-label');

    const mobileSwitch = screen.getByTestId('rule-switch-mobile-out_for_delivery-receiver');
    expect(mobileSwitch).toHaveAttribute('role', 'switch');
    expect(mobileSwitch).toHaveAttribute('aria-checked', 'false');
  });

  it('supports approved template picker, variable mapping, and operational retention lock', async () => {
    render(<WhatsAppSettingsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('whatsapp-settings-workspace')).toBeInTheDocument();
    });

    // Check operational retention auto-delete is locked/disabled
    fireEvent.click(screen.getByTestId('wa-subtab-operations'));
    const autoDeleteSwitch = screen.getByTestId('auto-delete-locked-switch');
    expect(autoDeleteSwitch).toBeDisabled();
    expect(autoDeleteSwitch).toHaveAttribute('aria-checked', 'false');

    // Open template picker on shipment rules
    fireEvent.click(screen.getByTestId('wa-subtab-rules'));
    fireEvent.click(screen.getByTestId('pick-template-desktop-shipment_created-sender'));

    const modal = screen.getByTestId('template-picker-modal');
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByText('Track Order')).toBeInTheDocument();

    const receiverNameSelect = screen.getByTestId('variable-mapping-select-receiverName');
    // Forbidden shipper.name must NOT be an option for receiverName
    expect(within(receiverNameSelect).queryByText(/shipper\.name/)).not.toBeInTheDocument();
    fireEvent.change(receiverNameSelect, { target: { value: 'receiver.name' } });
    fireEvent.click(screen.getByTestId('apply-template-mapping-btn'));

    expect(screen.queryByTestId('template-picker-modal')).not.toBeInTheDocument();
  });

  it('runs read-only credential validation and effective-policy preview', async () => {
    render(<WhatsAppSettingsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('validate-credentials-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('validate-credentials-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('validation-result-banner')).toBeInTheDocument();
    });
    expect(mocks.validateCredentials).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('wa-subtab-preview'));
    fireEvent.change(screen.getByTestId('preview-tracking-input'), { target: { value: 'TRK-1001' } });
    fireEvent.click(screen.getByTestId('run-policy-preview-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('policy-preview-result')).toBeInTheDocument();
    });
    expect(mocks.previewPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ trackingNumber: 'TRK-1001', eventType: 'shipment_created', recipientRole: 'sender' })
    );
    expect(screen.getByTestId('preview-decision-badge')).toHaveTextContent('SEND');
  });

  it('handles HTTP 409 VERSION_CONFLICT on save and reloads latest settings', async () => {
    mocks.updateSettings.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          code: 'VERSION_CONFLICT',
          currentVersion: 4,
          error: 'Settings updated by another admin (v4).'
        }
      }
    });

    render(<WhatsAppSettingsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('save-whatsapp-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('save-whatsapp-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('version-conflict-banner')).toBeInTheDocument();
    });
    expect(mocks.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ expectedVersion: 3 })
    );

    fireEvent.click(screen.getByTestId('reload-latest-settings-btn'));
    await waitFor(() => {
      expect(mocks.getSettings).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('whatsapp-settings-workspace')).toBeInTheDocument();
    });
  });

  it('mounts the shared WhatsApp workspace inside both SettingsPage (v1) and SettingsWhatsAppTabV2 (v2)', async () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/settings?tab=whatsapp']}>
        <SettingsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('whatsapp-settings-workspace')).toBeInTheDocument();
    });
    unmount();

    render(<SettingsWhatsAppTabV2 />);
    await waitFor(() => {
      expect(screen.getByTestId('whatsapp-settings-workspace')).toBeInTheDocument();
    });
  });
});
