-- Stage 3 follow-up for the extended (Draflow) catalog runtime in 0006.
-- The 0009 catalog trigger observes only the legacy state projection
-- (manager/owner/returned/approved/...). Step 1 -> step 2 advances inside the
-- same projected state 'owner', so add a workflow-state trigger and a handover
-- trigger. Existing 0009 events, messages, attempts and sink rows are retained.

CREATE TRIGGER delivery_catalog_workflow_state
AFTER UPDATE OF workflow_state, step_index ON catalog_requests
WHEN NEW.route_json IS NOT NULL
  AND OLD.state IS NEW.state
  AND (OLD.workflow_state IS NOT NEW.workflow_state OR OLD.step_index IS NOT NEW.step_index)
BEGIN
  INSERT OR IGNORE INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
  VALUES (
    'catalog-workflow:' || NEW.id || ':' || NEW.version,
    CASE
      WHEN NEW.workflow_state LIKE 'step-%' THEN 'catalog.approval_required'
      WHEN NEW.workflow_state = 'approved' THEN 'catalog.approved'
      ELSE 'catalog.decided'
    END,
    'catalog_request',NEW.id,NULL,
    json_object(
      'requestId',NEW.id,'itemId',NEW.item_id,'catalogRevision',NEW.catalog_revision,
      'fromState',OLD.state,'state',NEW.state,
      'fromWorkflowState',OLD.workflow_state,'workflowState',NEW.workflow_state,
      'stepIndex',NEW.step_index,'contentVersion',NEW.content_version,
      'requesterId',NEW.requester_id,'managerId',NEW.manager_id,'ownerId',NEW.owner_id,
      'ticketId',NEW.ticket_id,'version',NEW.version,'source','workflow'
    ),
    'catalog.workflow:' || NEW.id || ':' || NEW.version,
    NEW.updated_at
  );
END;

-- A handover keeps the pinned route snapshot but moves the current approver to
-- the successor. Notify only when the moved step is the request's current step;
-- future steps are notified by the normal transition event after the handover
-- row has been recorded.
CREATE TRIGGER delivery_catalog_handover
AFTER INSERT ON catalog_approver_handovers
BEGIN
  INSERT OR IGNORE INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
  SELECT
    'catalog-handover:' || NEW.request_id || ':' || NEW.content_version || ':' ||
      NEW.step_index || ':' || NEW.old_user_id || ':' || NEW.successor_id,
    'catalog.approval_required','catalog_request',NEW.request_id,NULL,
    json_object(
      'requestId',NEW.request_id,'itemId',r.item_id,'catalogRevision',r.catalog_revision,
      'fromState',r.state,'state',r.state,'workflowState',r.workflow_state,
      'stepIndex',NEW.step_index,'contentVersion',NEW.content_version,
      'previousApproverId',NEW.old_user_id,'approverId',NEW.successor_id,
      'requesterId',r.requester_id,'managerId',r.manager_id,'ownerId',r.owner_id,
      'ticketId',r.ticket_id,'version',r.version,'source','handover'
    ),
    'catalog.handover:' || NEW.request_id || ':' || NEW.content_version || ':' ||
      NEW.step_index || ':' || NEW.old_user_id || ':' || NEW.successor_id,
    NEW.occurred_at
  FROM catalog_requests r
  WHERE r.id = NEW.request_id
    AND r.content_version = NEW.content_version
    AND r.step_index = NEW.step_index
    AND r.workflow_state = 'step-' || NEW.step_index;
END;
