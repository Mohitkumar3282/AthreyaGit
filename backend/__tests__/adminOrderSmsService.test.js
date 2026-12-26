import { jest } from "@jest/globals";

const mockSettingFindOne = jest.fn();
const mockAdminFindOne = jest.fn();
const mockCustomerFindById = jest.fn();
const mockSendSmsIndiaHubMessage = jest.fn();

jest.unstable_mockModule("../app/models/setting.js", () => ({
  default: { findOne: mockSettingFindOne },
}));

jest.unstable_mockModule("../app/models/admin.js", () => ({
  default: { findOne: mockAdminFindOne },
}));

jest.unstable_mockModule("../app/models/customer.js", () => ({
  default: { findById: mockCustomerFindById },
}));

jest.unstable_mockModule("../app/services/smsIndiaHubService.js", () => ({
  sendSmsIndiaHubMessage: mockSendSmsIndiaHubMessage,
}));

const {
  parsePhoneList,
  resolveAdminSmsRecipients,
  buildAdminOrderSmsMessage,
  notifyAdminNewOrderSms,
  __testables,
} = await import("../app/services/adminOrderSmsService.js");

function makeLeanChain(value) {
  return {
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(value),
    }),
  };
}

describe("adminOrderSmsService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __testables.clearSentCache();
    delete process.env.ADMIN_ORDER_SMS_ENABLED;
    delete process.env.ADMIN_ORDER_SMS_PHONE;
    delete process.env.ADMIN_ORDER_SMS_DLT_TEMPLATE_ID;
    delete process.env.ADMIN_ORDER_SMS_TEMPLATE_TEXT;
    process.env.USE_REAL_SMS = "true";
  });

  it("parses and deduplicates Indian mobile numbers from comma-separated input", () => {
    expect(parsePhoneList("+91 9876543210, 9123456789; 9876543210, bad")).toEqual([
      "9876543210",
      "9123456789",
    ]);
  });

  it("resolves recipient using priority order", () => {
    expect(
      resolveAdminSmsRecipients({
        settings: {
          adminOrderSmsNumber: "9000000001",
          supportPhone: "9000000003",
          whatsappNumber: "9000000004",
        },
        env: { ADMIN_ORDER_SMS_PHONE: "9000000002" },
        adminDoc: { phone: "9000000005" },
      }),
    ).toEqual(["9000000001"]);

    expect(
      resolveAdminSmsRecipients({
        settings: { supportPhone: "9000000003", whatsappNumber: "9000000004" },
        env: {},
        adminDoc: { phone: "9000000005" },
      }),
    ).toEqual(["9000000003"]);

    expect(
      resolveAdminSmsRecipients({
        settings: {},
        env: {},
        adminDoc: { phone: "+919000000005" },
      }),
    ).toEqual(["9000000005"]);
  });

  it("builds a short <= 160 char alert SMS with order & customer details", () => {
    const msg = buildAdminOrderSmsMessage(
      {
        orderId: "ATH1234",
        expressService: "shop_to_home",
        paymentMode: "COD",
        pricing: { total: 249.6 },
        address: { name: "Ravi Kumar", phone: "+91 9876543210" },
      },
      null,
      {},
    );
    expect(msg.length).toBeLessThanOrEqual(160);
    expect(msg).toContain("Shop to Home");
    expect(msg).toContain("#ATH1234");
    expect(msg).toContain("Ravi Kumar");
    expect(msg).toContain("9876543210");
    expect(msg).toContain("Rs.250");
    expect(msg).toContain("COD");
  });

  it("sends SMS immediately and deduplicates duplicate triggers for the same orderId", async () => {
    mockSettingFindOne.mockReturnValue(
      makeLeanChain({
        adminOrderSmsEnabled: true,
        adminOrderSmsNumber: "9988776655",
      }),
    );
    mockSendSmsIndiaHubMessage.mockResolvedValue({ provider: "sms_india_hub" });
    process.env.ADMIN_ORDER_SMS_DLT_TEMPLATE_ID = "1207169999999999999";

    const order = {
      orderId: "ORD-101",
      paymentMode: "ONLINE",
      pricing: { total: 180 },
      address: { name: "Sita", phone: "9123456789" },
    };

    const first = await notifyAdminNewOrderSms(order);
    const second = await notifyAdminNewOrderSms(order);

    expect(first.sent).toBe(true);
    expect(second).toEqual({ sent: false, reason: "duplicate" });
    expect(mockSendSmsIndiaHubMessage).toHaveBeenCalledTimes(1);
    expect(mockSendSmsIndiaHubMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "9988776655",
        dltTemplateId: "1207169999999999999",
      }),
    );
  });

  it("respects disabled flag from settings without calling SMS provider", async () => {
    mockSettingFindOne.mockReturnValue(
      makeLeanChain({
        adminOrderSmsEnabled: false,
        adminOrderSmsNumber: "9988776655",
      }),
    );

    const res = await notifyAdminNewOrderSms({ orderId: "ORD-102" });
    expect(res).toEqual({ sent: false, reason: "disabled_by_settings" });
    expect(mockSendSmsIndiaHubMessage).not.toHaveBeenCalled();
  });

  it("mocks without sending when USE_REAL_SMS=false", async () => {
    process.env.USE_REAL_SMS = "false";
    mockSettingFindOne.mockReturnValue(
      makeLeanChain({
        adminOrderSmsEnabled: true,
        adminOrderSmsNumber: "9988776655",
      }),
    );

    const res = await notifyAdminNewOrderSms({
      orderId: "ORD-103",
      pricing: { total: 90 },
      address: { name: "Arjun", phone: "9001122334" },
    });
    expect(res.mocked).toBe(true);
    expect(res.sent).toBe(false);
    expect(mockSendSmsIndiaHubMessage).not.toHaveBeenCalled();
  });

  it("never throws when the SMS provider fails", async () => {
    mockSettingFindOne.mockReturnValue(
      makeLeanChain({
        adminOrderSmsEnabled: true,
        adminOrderSmsNumber: "9988776655",
      }),
    );
    mockSendSmsIndiaHubMessage.mockRejectedValue(new Error("Gateway down"));

    const res = await notifyAdminNewOrderSms({
      orderId: "ORD-104",
      pricing: { total: 120 },
      address: { name: "Meena", phone: "9001122335" },
    });
    expect(res.sent).toBe(false);
    expect(res.results?.[0]?.ok).toBe(false);
  });
});
