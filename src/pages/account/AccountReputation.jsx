import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { Star, TrendingUp, Plus, Trash2, Edit2, MessageSquare } from "lucide-react";
import { toast } from "sonner";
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

export default function AccountReputation() {
  const { accountId } = useParams();
  const [reviews, setReviews] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({
    platform: "google",
    rating: 5,
    review_text: "",
    reviewer_name: "",
    status: "pending"
  });

  useEffect(() => {
    fetchReviews();
  }, [accountId]);

  const fetchReviews = async () => {
    try {
      const res = await _getDocs("Review", { sub_account_id: accountId });
      setReviews(res || []);
    } catch (err) {
      toast.error("Failed to fetch reviews");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.reviewer_name || !form.review_text) {
      toast.error("Name and review text are required");
      return;
    }

    const payload = { ...form, sub_account_id: accountId, rating: Number(form.rating) };
    try {
      if (editingId) {
        await _updateDoc("Review", editingId, payload);
        toast.success("Review updated");
      } else {
        await _addDoc("Review", payload);
        toast.success("Review added");
      }
      setShowForm(false);
      resetForm();
      fetchReviews();
    } catch (err) {
      toast.error("Failed to save review");
    }
  };

  const handleDelete = async (id) => {
    if (!confirm("Are you sure you want to delete this review?")) return;
    try {
      await _deleteDoc("Review", id);
      toast.success("Review deleted");
      fetchReviews();
    } catch (err) {
      toast.error("Failed to delete review");
    }
  };

  const resetForm = () => {
    setForm({ platform: "google", rating: 5, review_text: "", reviewer_name: "", status: "pending" });
    setEditingId(null);
  };

  const openEdit = (review) => {
    setForm({
      platform: review.platform,
      rating: review.rating,
      review_text: review.review_text,
      reviewer_name: review.reviewer_name,
      status: review.status
    });
    setEditingId(review.id);
    setShowForm(true);
  };

  const avgRating = reviews.length > 0
    ? (reviews.reduce((acc, curr) => acc + curr.rating, 0) / reviews.length).toFixed(1)
    : "—";

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Reputation</h1>
        <button
          onClick={() => { resetForm(); setShowForm(true); }}
          className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors"
        >
          <Plus className="w-4 h-4" /> Add Review
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          { label: "Avg Rating", value: avgRating, icon: Star, color: "text-yellow-500", bg: "bg-yellow-50" },
          { label: "Total Reviews", value: reviews.length.toString(), icon: MessageSquare, color: "text-blue-500", bg: "bg-blue-50" },
          { label: "Requests Sent", value: "0", icon: TrendingUp, color: "text-green-500", bg: "bg-green-50" },
        ].map((s, i) => (
          <div key={i} className="bg-card border border-border rounded-xl p-5 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground mb-1">{s.label}</p>
              <p className="text-2xl font-bold">{s.value}</p>
            </div>
            <div className={`w-10 h-10 rounded-xl ${s.bg} flex items-center justify-center`}>
              <s.icon className={`w-5 h-5 ${s.color}`} />
            </div>
          </div>
        ))}
      </div>

      {showForm && (
        <div className="bg-card border border-border rounded-xl p-6">
          <h2 className="text-lg font-semibold mb-4">{editingId ? "Edit Review" : "Add Review"}</h2>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Reviewer Name</label>
                <input
                  type="text"
                  value={form.reviewer_name}
                  onChange={e => setForm({...form, reviewer_name: e.target.value})}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                  placeholder="John Doe"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Platform</label>
                <select
                  value={form.platform}
                  onChange={e => setForm({...form, platform: e.target.value})}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                >
                  <option value="google">Google</option>
                  <option value="yelp">Yelp</option>
                  <option value="facebook">Facebook</option>
                </select>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Rating (1-5)</label>
                <input
                  type="number"
                  min="1" max="5"
                  value={form.rating}
                  onChange={e => setForm({...form, rating: e.target.value})}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Status</label>
                <select
                  value={form.status}
                  onChange={e => setForm({...form, status: e.target.value})}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                >
                  <option value="pending">Pending</option>
                  <option value="responded">Responded</option>
                </select>
              </div>
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Review Text</label>
              <textarea
                value={form.review_text}
                onChange={e => setForm({...form, review_text: e.target.value})}
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-primary min-h-[100px]"
                placeholder="Write the review text here..."
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 bg-muted text-foreground rounded-lg text-sm font-medium hover:bg-muted/80">Cancel</button>
              <button type="submit" className="px-4 py-2 bg-primary text-white rounded-lg text-sm font-medium hover:bg-primary/90">Save Review</button>
            </div>
          </form>
        </div>
      )}

      <div className="bg-card border border-border rounded-xl p-6">
        <h2 className="text-sm font-semibold mb-4">Recent Reviews</h2>
        {loading ? (
          <div className="text-center py-8 text-muted-foreground">Loading reviews...</div>
        ) : reviews.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground">
            <Star className="w-12 h-12 mx-auto opacity-20 mb-3" />
            <p className="text-sm">No reviews yet</p>
            <p className="text-xs mt-1">Send review requests to your customers to start collecting feedback</p>
            <button
              onClick={() => setShowForm(true)}
              className="mt-4 px-4 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors"
            >
              Add Manual Review
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {reviews.map(review => (
              <div key={review.id} className="border border-border rounded-lg p-4 flex gap-4">
                <div className="w-10 h-10 bg-primary/10 rounded-full flex items-center justify-center text-primary font-bold flex-shrink-0">
                  {review.reviewer_name[0]?.toUpperCase()}
                </div>
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold">{review.reviewer_name}</h3>
                      <div className="flex items-center gap-2 mt-0.5">
                        <div className="flex">
                          {[...Array(5)].map((_, i) => (
                            <Star key={i} className={`w-3 h-3 ${i < review.rating ? "fill-yellow-400 text-yellow-400" : "text-gray-300"}`} />
                          ))}
                        </div>
                        <span className="text-[10px] text-muted-foreground uppercase px-1.5 py-0.5 bg-muted rounded">
                          {review.platform}
                        </span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded ${review.status === "responded" ? "bg-green-100 text-green-700" : "bg-yellow-100 text-yellow-700"}`}>
                          {review.status}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button onClick={() => openEdit(review)} className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-md">
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button onClick={() => handleDelete(review.id)} className="p-1.5 text-red-500/70 hover:text-red-500 hover:bg-red-50 rounded-md">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground mt-2">{review.review_text}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}