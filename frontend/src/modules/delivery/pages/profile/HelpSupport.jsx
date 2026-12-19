import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Mail,
  Phone,
  HelpCircle,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import Card from "@/shared/components/ui/Card";
import { useSettings } from "@core/context/SettingsContext";
import { mailHref, telHref } from "@/shared/utils/contactLinks";
import { motion, AnimatePresence } from "framer-motion";

const HelpSupport = () => {
  const navigate = useNavigate();
  const { settings } = useSettings();

  // Only the contacts the admin has filled in are shown.
  const channels = [
    { label: "Call Support", value: settings?.supportPhone, href: telHref(settings?.supportPhone), icon: Phone },
    { label: "Email Support", value: settings?.supportEmail, href: mailHref(settings?.supportEmail), icon: Mail },
  ].filter((channel) => channel.href);

  const faqs = [
    {
      question: "How do I change my bank account details?",
      answer:
        "Go to Profile > Bank Account, type the new account number and IFSC code, and save.",
    },
    {
      question: "What if I can't find the customer's location?",
      answer:
        "Use the in-app map navigation. If you're still stuck, you can call the customer directly using the 'Call' button on the order screen.",
    },
    {
      question: "How are my earnings calculated?",
      answer:
        "Your pay for an order depends on the delivery distance, plus any tip from the customer. You can see the amount for every order in the Earnings tab.",
    },
    {
      question: "I had an accident during delivery. What to do?",
      answer:
        "Stop at a safe place and call 112 for police or ambulance. You can also call from Profile > Safety & Privacy. After that, tell support so your order can be given to another rider.",
    },
  ];

  const [openIndex, setOpenIndex] = useState(null);

  const toggleAccordion = (index) => {
    setOpenIndex(openIndex === index ? null : index);
  };

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      {/* Header */}
      <div className="bg-white shadow-sm sticky top-0 z-10">
        <div className="flex items-center p-4">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-full hover:bg-gray-100 transition-colors mr-2">
            <ArrowLeft size={20} className="text-gray-600" />
          </button>
          <h1 className="ds-h3 text-gray-900">Help & Support</h1>
        </div>
      </div>

      <div className="p-4 max-w-lg mx-auto space-y-6">
        {/* Support Channels */}
        {channels.length > 0 && (
          <section className="grid gap-3">
            {channels.map(({ label, value, href, icon: Icon }) => (
              <a key={label} href={href} className="block">
                <Card className="hover:shadow-md transition-shadow" contentClassName="flex items-center">
                  <div className="w-12 h-12 shrink-0 bg-brand-100 rounded-full flex items-center justify-center text-brand-600 mr-4">
                    <Icon size={24} />
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-bold text-gray-800">{label}</h4>
                    <p className="text-[14px] text-gray-700 mt-0.5 break-all">{value}</p>
                  </div>
                </Card>
              </a>
            ))}
          </section>
        )}

        {/* FAQs */}
        <section>
          <h2 className="text-lg font-bold text-gray-900 mb-4 flex items-center">
            <HelpCircle size={20} className="mr-2 text-primary" /> Frequently
            Asked Questions
          </h2>
          <div className="space-y-3">
            {faqs.map((faq, index) => (
              <Card
                key={index}
                className="overflow-hidden cursor-pointer"
                onClick={() => toggleAccordion(index)}>
                <div className="p-4 flex justify-between items-center bg-white">
                  <h4 className="font-medium text-gray-800 text-[16px] pr-4">
                    {faq.question}
                  </h4>
                  {openIndex === index ? (
                    <ChevronUp size={18} className="text-gray-600" />
                  ) : (
                    <ChevronDown size={18} className="text-gray-600" />
                  )}
                </div>
                <AnimatePresence>
                  {openIndex === index && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="bg-gray-50">
                      <div className="p-4 text-[16px] text-gray-600 border-t border-gray-100 leading-relaxed">
                        {faq.answer}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </Card>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};

export default HelpSupport;
