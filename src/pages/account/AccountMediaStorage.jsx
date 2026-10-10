import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { HardDrive, Upload, FileText, Trash2 } from "lucide-react";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";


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

  const handleUpload = () => {
    const url = window.prompt("Enter file URL:");
    if (!url) return;
    const name = window.prompt("Enter file name:");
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

  const handleDelete = (id) => {
    if (window.confirm("Are you sure you want to delete this file?")) {
      _deleteDoc("MediaFile", id).then(() => {
        fetchFiles();
      });
    }
  };

  const fileList = files || [];
  const totalSize = fileList.reduce((acc, f) => acc + (Number(f.size_bytes) || 0), 0);
  const totalMb = (totalSize / (1024 * 1024)).toFixed(2);

  return (
    <div className="p-8 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Media Storage</h1>
          <p className="text-sm text-muted-foreground mt-1">Manage all your uploaded files and media</p>
        </div>
        <button
          onClick={handleUpload}
          className="flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors"
        >
          <Upload className="w-4 h-4" /> Upload File
        </button>
      </div>

      <div className="bg-card border border-border rounded-2xl p-6">
        <div className="mb-3">
          <div className="flex justify-between text-sm mb-1.5">
            <span className="font-medium">Storage Used</span>
            <span className="text-muted-foreground">{totalMb} MB</span>
          </div>
          <div className="w-full bg-muted rounded-full h-2.5">
            <div className="bg-primary h-2.5 rounded-full" style={{ width: "24%" }} />
          </div>
        </div>
      </div>

      <div className="bg-card border border-border rounded-2xl">
        {fileList.length > 0 ? (
          <div className="divide-y divide-border">
            {fileList.map(f => (
              <div key={f.id} className="p-4 flex items-center justify-between hover:bg-muted/50 transition-colors">
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 bg-blue-100 text-blue-600 rounded-xl flex items-center justify-center">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <a href={f.url} target="_blank" rel="noreferrer" className="text-sm font-medium hover:underline">
                      {f.name}
                    </a>
                    <p className="text-xs text-muted-foreground">
                      {((f.size_bytes || 0) / 1024).toFixed(1)} KB
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => handleDelete(f.id)}
                  className="p-2 text-muted-foreground hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-16 text-muted-foreground">
            <HardDrive className="w-10 h-10 mx-auto mb-3 opacity-20" />
            <p className="font-medium text-foreground">No files uploaded yet</p>
            <p className="text-sm mt-1">Upload images, videos, and documents to use across your account.</p>
          </div>
        )}
      </div>
    </div>
  );
}