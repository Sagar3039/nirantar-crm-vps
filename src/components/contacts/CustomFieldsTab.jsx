import CustomFieldsManager from "@/components/settings/CustomFieldsManager";

export default function CustomFieldsTab({ accountId }) {
  return <CustomFieldsManager accountId={accountId} initialObjectType="Contact" />;
}
