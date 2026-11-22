/**
 * Media Storage (GoHighLevel layout, docs/ghl-reference/ghl-media-storage.png): one library of images, videos, audio
 * and documents for emails, sites, funnels, courses and messages. Everything is in <MediaLibrary>, which the
 * <MediaPicker> of every builder uses too: src/components/marketing/media/.
 */
import { useParams } from "react-router-dom";
import { Page } from "@/components/app/kit";
import MediaLibrary from "@/components/marketing/media/MediaLibrary";

export default function AccountMediaStorage() {
  const { accountId } = useParams();
  return (
    <Page>
      <MediaLibrary key={accountId} accountId={accountId} variant="page" />
    </Page>
  );
}
