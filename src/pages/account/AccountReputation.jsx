import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { Star, Send, Plus, Trash2, Edit2, MessageSquare } from "lucide-react";

import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";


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
    if (!(await confirmAction({ title: "Delete this review?", description: "The review is permanently deleted.", confirmText: "Delete Review" }))) return;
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

  const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
  const selectCls =
    "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";
  const respondedCount = reviews.filter((r) => r.status === "responded").length;
  const openAdd = () => { resetForm(); setShowForm(true); };

  return (
    <Page>
      <PageHeader
        title="Reputation"
        description="Collect and track reviews from Google, Yelp and Facebook."
        actions={
          <Button size="sm" onClick={openAdd}>
            <Plus aria-hidden="true" />
            Add Review
          </Button>
        }
      />

      <StatGrid className="lg:grid-cols-3">
        <StatCard label="Average Rating" icon={Star} value={avgRating} hint={reviews.length ? "out of 5" : "No reviews yet"} />
        <StatCard label="Reviews" icon={MessageSquare} value={reviews.length.toLocaleString()} hint={`${respondedCount} responded`} />
        <StatCard label="Requests Sent" icon={Send} value="0" className="col-span-2 lg:col-span-1" />
      </StatGrid>

      <Section flush title="Reviews" description={loading ? "Loading…" : `${reviews.length} review${reviews.length === 1 ? "" : "s"}`}>
        {loading ? (
          <ul className="divide-y divide-line border-t border-line">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex items-center gap-3 px-5 py-4">
                <div className="h-8 w-8 animate-pulse rounded-full bg-surface-3" />
                <div className="h-3 w-48 animate-pulse rounded bg-surface-3" />
              </li>
            ))}
          </ul>
        ) : reviews.length === 0 ? (
          <EmptyState
            className="border-t border-line"
            icon={Star}
            title="No reviews yet"
            body="Ask customers for a review, or add one you received elsewhere."
            action={
              <Button variant="outline" size="sm" onClick={openAdd}>
                <Plus aria-hidden="true" />
                Add Review
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {reviews.map((review) => (
              <li key={review.id} className="group flex gap-3.5 px-5 py-4 transition-colors hover:bg-surface-2">
                <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line bg-surface-3 text-[12.5px] font-semibold text-ink-2">
                  {review.reviewer_name?.[0]?.toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <h3 className="text-[13.5px] font-medium text-ink">{review.reviewer_name}</h3>
                    <span className="flex" role="img" aria-label={`${review.rating} out of 5 stars`}>
                      {[...Array(5)].map((_, i) => (
                        <Star aria-hidden="true" key={i} className={cn("h-3.5 w-3.5", i < review.rating ? "fill-amber-400 text-amber-400" : "text-ink-4")} />
                      ))}
                    </span>
                    <span className="text-[12px] capitalize text-ink-3">{review.platform}</span>
                    <StatusPill tone={review.status === "responded" ? "green" : "amber"} className="capitalize">
                      {review.status}
                    </StatusPill>
                  </div>
                  <p className="mt-1.5 text-[13.5px] leading-6 text-ink-2">{review.review_text}</p>
                </div>
                <div className="flex shrink-0 items-start gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Edit review" onClick={() => openEdit(review)}>
                    <Edit2 aria-hidden="true" />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label="Delete review" onClick={() => handleDelete(review.id)}>
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Review" : "Add Review"}</DialogTitle>
            <DialogDescription>Record a review you received on another platform.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="rv-name" className={fieldLabel}>Reviewer Name</label>
                <Input id="rv-name" type="text" autoComplete="off" value={form.reviewer_name} onChange={(e) => setForm({ ...form, reviewer_name: e.target.value })} placeholder="Jane Doe" />
              </div>
              <div>
                <label htmlFor="rv-platform" className={fieldLabel}>Platform</label>
                <select id="rv-platform" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })} className={selectCls}>
                  <option value="google">Google</option>
                  <option value="yelp">Yelp</option>
                  <option value="facebook">Facebook</option>
                </select>
              </div>
              <div>
                <label htmlFor="rv-rating" className={fieldLabel}>Rating (1–5)</label>
                <Input id="rv-rating" type="number" inputMode="numeric" min="1" max="5" value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })} />
              </div>
              <div>
                <label htmlFor="rv-status" className={fieldLabel}>Status</label>
                <select id="rv-status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className={selectCls}>
                  <option value="pending">Pending</option>
                  <option value="responded">Responded</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="rv-text" className={fieldLabel}>Review</label>
              <Textarea id="rv-text" value={form.review_text} onChange={(e) => setForm({ ...form, review_text: e.target.value })} className="min-h-[100px]" placeholder="Paste the review text…" />
            </div>
            <DialogFooter className="gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button type="submit">Save Review</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
