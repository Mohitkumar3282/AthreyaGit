import React from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Eye, Phone, Shield } from "lucide-react";
import Card from "@/shared/components/ui/Card";
import { useSettings } from "@core/context/SettingsContext";

// India's single number for police, ambulance and fire.
const EMERGENCY_NUMBER = "112";

const SafetyPrivacy = () => {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const appName = settings?.appName || "App";

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      <div className="bg-white shadow-sm sticky top-0 z-10">
        <div className="flex items-center p-4">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-full hover:bg-gray-100 transition-colors mr-2">
            <ArrowLeft size={20} className="text-gray-600" />
          </button>
          <h1 className="ds-h3 text-gray-900">Safety & Privacy</h1>
        </div>
      </div>

      <div className="p-4 max-w-lg mx-auto space-y-6">
        <section>
          <h2 className="text-lg font-bold text-gray-900 mb-3 flex items-center">
            <Shield size={20} className="mr-2 text-primary" /> Emergency
          </h2>
          <Card className="p-4">
            <p className="text-[16px] text-gray-700 mb-4">
              In an accident or any danger, stop at a safe place and call {EMERGENCY_NUMBER} for police, ambulance or
              fire.
            </p>
            <a
              href={`tel:${EMERGENCY_NUMBER}`}
              className="flex items-center justify-center w-full py-3 rounded-xl bg-red-600 text-white font-bold">
              <Phone size={18} className="mr-2" /> Call {EMERGENCY_NUMBER}
            </a>
          </Card>
        </section>

        <div className="bg-brand-50 p-4 rounded-xl flex items-start">
          <Eye size={20} className="text-brand-600 mr-3 flex-shrink-0 mt-0.5" />
          <p className="text-[16px] text-brand-800">
            {appName} values your privacy. Customers can see your location only while you are delivering their order.
          </p>
        </div>
      </div>
    </div>
  );
};

export default SafetyPrivacy;
