import { Component } from 'react';
import { connect } from 'react-redux';
import { setFilter } from '../lib/notesSlice';

class FilterBar extends Component {
  state = { draft: '' };

  render() {
    return (
      <form onSubmit={() => this.props.setFilter(this.state.draft)}>
        <input value={this.state.draft} placeholder={this.props.filter} />
      </form>
    );
  }
}

const mapStateToProps = state => ({ filter: state.notes.filter });

export default connect(mapStateToProps, { setFilter })(FilterBar);
