import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Clock, Eye, EyeOff, FileCheck, FileX, Loader2 } from "lucide-react";
import Button from "@/shared/components/ui/Button";
import Card from "@/shared/components/ui/Card";
import { toast } from "sonner";
import { deliveryApi } from "../../services/deliveryApi";

const DOCUMENT_TYPES = [
  { key: "aadhar", title: "Aadhaar Card" },
  { key: "pan", title: "PAN Card" },
  { key: "drivingLicense", title: "Driving Licence" },
];

const getStatus = (url, isVerified) => {
  if (!url) return { label: "Not uploaded", icon: FileX, badge: "bg-gray-100 text-gray-600" };
  if (isVerified) return { label: "Verified", icon: FileCheck, badge: "bg-brand-50 text-brand-600" };
  return { label: "In review", icon: Clock, badge: "bg-amber-50 text-amber-700" };
};

const DocumentCard = ({ title, number, url, isVerified }) => {
  const [isOpen, setIsOpen] = useState(false);
  // PDFs cannot be shown as a picture; they get a link instead.
  const [isPicture, setIsPicture] = useState(true);
  const status = getStatus(url, isVerified);
  const StatusIcon = status.icon;

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="font-bold text-gray-900">{title}</h4>
          {number && <p className="text-[14px] text-gray-600 mt-0.5 break-all">{number}</p>}
        </div>
        <span
          className={`shrink-0 flex items-center px-2 py-1 rounded text-[13.5px] font-bold whitespace-nowrap ${status.badge}`}>
          <StatusIcon size={14} className="mr-1" /> {status.label}
        </span>
      </div>

      {url && (
        <Button variant="outline" size="sm" className="mt-3 w-full" onClick={() => setIsOpen((open) => !open)}>
          {isOpen ? <EyeOff size={16} className="mr-2" /> : <Eye size={16} className="mr-2" />}
          {isOpen ? "Hide file" : "View file"}
        </Button>
      )}

      {url && isOpen && (
        <div className="mt-3">
          {isPicture ? (
            <img
              src={url}
              alt={title}
              onError={() => setIsPicture(false)}
              className="w-full rounded-lg border border-gray-200 bg-gray-50"
            />
          ) : (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="block text-center text-primary font-bold underline">
              Open file
            </a>
          )}
        </div>
      )}
    </Card>
  );
};

/** The documents the rider sent at sign up. Only support can change them. */
const Documents = () => {
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    deliveryApi
      .getProfile()
      .then((res) => setProfile(res.data?.result || res.data?.data || null))
      .catch(() => toast.error("Could not load your documents"))
      .finally(() => setIsLoading(false));
  }, []);

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      <div className="bg-white shadow-sm sticky top-0 z-10">
        <div className="flex items-center p-4">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-full hover:bg-gray-100 transition-colors mr-2">
            <ArrowLeft size={20} className="text-gray-600" />
          </button>
          <h1 className="ds-h3 text-gray-900">Documents</h1>
        </div>
      </div>

      <div className="p-4 max-w-lg mx-auto space-y-4">
        {isLoading ? (
          <div className="flex justify-center py-20">
            <Loader2 className="animate-spin text-primary" size={28} />
          </div>
        ) : !profile ? (
          <p className="text-center text-gray-600 py-20">Your documents could not be loaded. Please try again.</p>
        ) : (
          <>
            {DOCUMENT_TYPES.map(({ key, title }) => (
              <DocumentCard
                key={key}
                title={title}
                number={key === "drivingLicense" ? profile.drivingLicenseNumber : ""}
                url={profile.documents?.[key]}
                isVerified={profile.isVerified === true}
              />
            ))}
            <div className="bg-brand-50 p-4 rounded-xl">
              <p className="text-[14px] text-brand-800">
                To add or change a document, please contact support from Profile &gt; Help &amp; Support.
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default Documents;
