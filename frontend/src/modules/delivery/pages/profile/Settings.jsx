import React from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Bell, ChevronDown, Globe } from "lucide-react";
import Card from "@/shared/components/ui/Card";
import LanguagePicker from "@shared/components/LanguagePicker";
import { LANGUAGES } from "@core/i18n/dictionary";

const Settings = () => {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      <div className="bg-white shadow-sm sticky top-0 z-10">
        <div className="flex items-center p-4">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-full hover:bg-gray-100 transition-colors mr-2">
            <ArrowLeft size={20} className="text-gray-600" />
          </button>
          <h1 className="ds-h3 text-gray-900">App Settings</h1>
        </div>
      </div>

      <div className="p-4 max-w-lg mx-auto">
        <Card className="divide-y divide-gray-100">
          <div className="p-4 flex justify-between items-center gap-3">
            <div className="flex items-center">
              <Globe size={20} className="text-gray-600 mr-3" />
              <h4 className="font-medium text-gray-800">Language</h4>
            </div>
            <LanguagePicker
              renderTrigger={({ toggle, language }) => (
                <button
                  type="button"
                  onClick={toggle}
                  className="flex items-center gap-1 px-3 py-2 rounded-lg border border-gray-200 text-gray-800 font-bold text-[15px]">
                  {LANGUAGES.find((l) => l.code === language)?.native || "English"}
                  <ChevronDown size={16} className="text-gray-500" />
                </button>
              )}
            />
          </div>

          <div className="p-4 flex items-start">
            <Bell size={20} className="text-gray-600 mr-3 mt-0.5 flex-shrink-0" />
            <div>
              <h4 className="font-medium text-gray-800">Order notifications</h4>
              <p className="text-[14px] text-gray-700 mt-0.5">
                You get order alerts while you are logged in. To change the sound or allow alerts, open this app&apos;s
                notification settings on your phone.
              </p>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
};

export default Settings;
