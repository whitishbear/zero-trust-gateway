// Northwind expense approval, the Cedar version of policy/openfga/model.fga.
// Cedar evaluates attributes the caller passes in; OpenFGA walks a stored graph.

@id("manager-approves")
permit (principal, action == Action::"approve", resource)
when { resource.submitter has manager && resource.submitter.manager == principal };

@id("delegate-approves")
permit (principal, action == Action::"approve", resource)
when {
  resource.submitter has manager &&
  resource.submitter.manager.delegates.contains(principal)
};

@id("finance-approves")
permit (principal, action == Action::"approve", resource)
when { principal in Group::"finance" };

// forbid always wins over permit: the "but not submitter" of the OpenFGA model.
@id("no-self-approval")
forbid (principal, action == Action::"approve", resource)
when { resource.submitter == principal };

@id("submitter-views")
permit (principal, action == Action::"view", resource)
when { resource.submitter == principal };

@id("approvers-view")
permit (principal, action == Action::"view", resource)
when {
  (resource.submitter has manager &&
   (resource.submitter.manager == principal ||
    resource.submitter.manager.delegates.contains(principal))) ||
  principal in Group::"finance"
};
