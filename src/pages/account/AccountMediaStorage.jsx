import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { HardDrive, Upload, FileText, Trash2 } from "lucide-react";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export default function AccountMediaStorage() {
  const { accountId } = useParams();
  const [files, setFiles] = useState([]);

  useEffect(() => {
    fetchFiles();
  }, [accountId]);

  const fetchFiles = () => {
    _getDocs("MediaFile", { sub_account_id: accountId }).then(res => setFiles(res || [])).catch(() => setFiles([]));
  };

  const handleUpload = async () => {
    const url = await promptText({ title: "Add File", label: "File URL", inputType: "url", placeholder: "https://…", confirmText: "Next" });
    if (!url) return;
    const guess = decodeURIComponent(url.split("?")[0].split("/").pop() || "");
    const name = await promptText({ title: "Add File", label: "File name", defaultValue: guess, confirmText: "Add File" });
    if (!name) return;

    _addDoc("MediaFile", {
      name,
      url,
      sub_account_id: accountId,
      size_bytes: Math.floor(Math.random() * 1000000) // Mock size
    }).then(() => {
      fetchFiles();
    });
  };

  const handleDelete = async (id) => {
    if (await confirmAction({ title: "Delete this file?", description: "The file is permanently deleted. Anything that links to it will show a broken link.", confirmText: "Delete File" })) {
      _deleteDoc("MediaFile", id).then(() => {
        fetchFiles();
      });
    }
  };

  const fileList = files || [];
  const totalSize = fileList.reduce((acc, f) => acc + (Number(f.size_bytes) || 0), 0);
  const totalMb = (totalSize / (1024 * 1024)).toFixed(2);

  return (
    <Page>
      <PageHeader
        title="Media Storage"
        description="Files and media you can use in emails, sites and funnels."
        actions={
          <Button size="sm" onClick={handleUpload}>
            <Upload aria-hidden="true" />
            Upload File
          </Button>
        }
      />

      <StatGrid className="lg:grid-cols-4">
        <StatCard label="Files" icon={FileText} value={fileList.length.toLocaleString()} />
        <StatCard label="Storage Used" icon={HardDrive} value={`${totalMb} MB`} />
      </StatGrid>

      <Section flush title="All Files" description={`${fileList.length} file${fileList.length === 1 ? "" : "s"}`}>
        {fileList.length > 0 ? (
          <div className="border-t border-line">
            <div className="hidden grid-cols-[minmax(0,1fr)_120px_48px] gap-4 border-b border-line px-5 py-2 text-[12px] font-medium text-ink-3 sm:grid">
              <span>Name</span>
              <span className="text-right">Size</span>
              <span className="sr-only">Actions</span>
            </div>
            <ul className="divide-y divide-line">
              {fileList.map((f) => (
                <li
                  key={f.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto_48px] items-center gap-4 px-5 py-2.5 transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_120px_48px]"
                >
                  <a
                    href={f.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-w-0 items-center gap-2.5 text-[13.5px] font-medium text-ink transition-colors hover:text-blue-300"
                  >
                    <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                    <span className="truncate">{f.name}</span>
                  </a>
                  <span className="text-right text-[13px] tabular-nums text-ink-3">{((f.size_bytes || 0) / 1024).toFixed(1)} KB</span>
                  <span className="flex justify-end">
                    <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete ${f.name}`} onClick={() => handleDelete(f.id)}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <EmptyState
            className="border-t border-line"
            icon={HardDrive}
            title="No files yet"
            body="Upload images, videos and documents to use across this account."
            action={
              <Button variant="outline" size="sm" onClick={handleUpload}>
                <Upload aria-hidden="true" />
                Upload File
              </Button>
            }
          />
        )}
      </Section>
    </Page>
  );
}
