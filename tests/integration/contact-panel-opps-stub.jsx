// The pipeline's own component is tested by the opportunities tests; the panel only has to mount it for this contact.
export default function ContactOpportunities({ contact }) {
  return <div data-testid="opps-stub">Opportunities of {contact?.id}<button type="button">Add opportunity</button></div>;
}
